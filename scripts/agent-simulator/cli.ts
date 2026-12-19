import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import dotenv from 'dotenv'
import { getServerEnvironment } from '@/config/env'
import { contentOperationsErrorMessage } from '@/modules/content/generation/operator-presentation'
import { ContentServiceError } from '@/modules/content/service-contracts'
import { appendWordList, type Command, parseCommand, SimulatorError } from './contracts'

const help = `Agent 业务流程模拟（本地真实业务入口）

pnpm agent:simulate <command> [--input file.json] [--actor admin-user-id]

models        列出可选真实模型及内容生成能力
sources       列出已有基础来源
source        创建来源
words         登记缺失词条，复用已有精确词条
start         创建会话；新需求按正式流程冻结当前 Agent 配置
turn          发送一轮自然语言消息，可用 wordsFile 附带词表文件
answer        提交当前澄清卡的结构化答案
conversation  查看消息、Facts、方案和轨迹
approve       确认指定方案与词条；未指定音频选项时沿用冻结的 Agent 默认设置
batch         查看批次、Run、重试和 Draft 引用
process       执行指定批次的一轮可领取文本任务
retry         显式创建一个重试 Run
cancel        取消指定排队中或执行中的 Run
regenerate    对已结束 Run 带补充说明重新生成
content       查看指定 Revision 的内容

输入示例与操作步骤：scripts/agent-simulator/README.md
--validate-only  仅校验 JSON 输入，不读取环境、不连接数据库
--help          显示帮助

运行数据保存在当前本地数据库；turn/process 使用真实 Provider。
process 遇到退避、正在执行或失败任务会返回状态，退出码为 2。
process 只推进文本任务；自动音频按确认时的配置交给常驻 Worker，审核和发布使用管理端。
`

async function withWordList(command: Command): Promise<Command> {
  if (command.name !== 'turn' || !command.input.wordsFile) return command
  let content: string
  try {
    content = await readFile(command.input.wordsFile, 'utf8')
  } catch {
    throw new SimulatorError('无法读取词表文件。')
  }
  return {
    ...command,
    input: { ...command.input, text: appendWordList(command.input.text, content) },
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean' },
      input: { type: 'string' },
      actor: { type: 'string' },
      'validate-only': { type: 'boolean' },
    },
  })
  if (values.help || positionals.length === 0) {
    process.stdout.write(help)
    return
  }
  const [name] = positionals
  if (!name || positionals.length !== 1) throw new SimulatorError('只接受一个命令。')
  let rawInput: unknown = {}
  if (values.input) {
    try {
      rawInput = JSON.parse(await readFile(values.input, 'utf8'))
    } catch {
      throw new SimulatorError('无法读取输入文件，或文件不是有效 JSON。')
    }
  }
  const command = await withWordList(parseCommand(name, rawInput))
  if (values['validate-only']) {
    process.stdout.write(`${JSON.stringify({ event: 'input_validated', command: command.name })}\n`)
    return
  }
  dotenv.config({ path: '.env', quiet: true })
  if (getServerEnvironment().APP_ENV !== 'local') {
    throw new SimulatorError('业务模拟入口仅支持 APP_ENV=local。')
  }
  const { sql } = await import('@/db/client')
  const controller = new AbortController()
  const stop = () => controller.abort()
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    const { initializeBusinessCalendarRuntime } = await import(
      '@/modules/business-calendar/runtime'
    )
    await initializeBusinessCalendarRuntime()
    const { executeCommand, resolveActor } = await import('./runtime')
    const actor = await resolveActor(values.actor)
    process.stdout.write(
      `${JSON.stringify({ event: 'command_started', command: command.name, actorId: actor.adminUserId, requestId: actor.requestId })}\n`,
    )
    const result = await executeCommand(command, actor, controller.signal)
    process.stdout.write(`${JSON.stringify({ event: 'command_completed', ...result })}\n`)
    process.exitCode = controller.signal.aborted ? 130 : result.pending ? 2 : 0
  } catch (error) {
    if (!controller.signal.aborted) throw error
    process.stderr.write(
      `${JSON.stringify({ event: 'command_interrupted', command: command.name })}\n`,
    )
    process.exitCode = 130
  } finally {
    process.removeListener('SIGINT', stop)
    process.removeListener('SIGTERM', stop)
    await sql.end()
  }
}

try {
  await main()
} catch (error) {
  // Do not print raw SDK, database, configuration errors or their connection details.
  const code = error instanceof ContentServiceError ? error.code : 'SIMULATION_FAILED'
  const message =
    error instanceof SimulatorError
      ? error.message
      : error instanceof ContentServiceError
        ? contentOperationsErrorMessage(error.code)
        : '命令未完成。请检查命令参数、本地环境与数据库；已有运行可用 conversation / batch 查看。'
  process.stderr.write(`${JSON.stringify({ event: 'command_failed', code, message })}\n`)
  process.exitCode = 1
}
