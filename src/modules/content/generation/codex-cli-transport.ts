import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

/**
 * Temporary transport (branch feat/codex-cli-transport, not merged): some relays only accept the
 * official Codex client, so the Worker sends each content call through `codex exec` instead of
 * HTTP. Everything before and after the call (prompts, validation, repair, recording) is unchanged.
 */
export const CODEX_CLI_TRANSPORT = 'codex-cli'

export function codexCliTransportEnabled(): boolean {
  return process.env.CONTENT_GENERATION_TRANSPORT === CODEX_CLI_TRANSPORT
}

const API_KEY_ENV = 'CONTEXTA_CODEX_API_KEY'

export type CodexExecInput = {
  baseUrl: string
  apiKey: string
  model: string
  system: string
  prompt: string
  timeoutMs: number
  signal?: AbortSignal
}

export type CodexExecResult = {
  text: string
  usage: {
    inputTokens: number | null
    outputTokens: number | null
    cacheReadTokens: number | null
  }
}

export class CodexExecError extends Error {
  readonly status: number

  constructor(message: string, status = 0) {
    super(message)
    this.name = 'CodexExecError'
    this.status = status
  }
}

function tomlString(value: string): string {
  return JSON.stringify(value)
}

function codexConfig(input: Pick<CodexExecInput, 'baseUrl' | 'model'>): string {
  return [
    `model = ${tomlString(input.model)}`,
    'model_provider = "contexta"',
    '',
    '[model_providers.contexta]',
    'name = "contexta"',
    `base_url = ${tomlString(input.baseUrl)}`,
    `env_key = ${tomlString(API_KEY_ENV)}`,
    'wire_api = "responses"',
    '',
  ].join('\n')
}

function codexPrompt(system: string, prompt: string): string {
  return [
    '这是一次纯文本内容生成任务。不要运行任何命令，不要读取或修改任何文件，直接在最终回复中给出结果。',
    '',
    '<system_policy>',
    system,
    '</system_policy>',
    '',
    '<task>',
    prompt,
    '</task>',
  ].join('\n')
}

type UsageTotals = { input: number; output: number; cached: number; seen: boolean }

function readNumber(record: Record<string, unknown>, key: string): number {
  const value = record[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function collectEvent(line: string, usage: UsageTotals, failures: string[]) {
  let event: unknown
  try {
    event = JSON.parse(line)
  } catch {
    return
  }
  if (!event || typeof event !== 'object') return
  const record = event as Record<string, unknown>
  if (record.type === 'turn.completed' && record.usage && typeof record.usage === 'object') {
    const u = record.usage as Record<string, unknown>
    usage.input += readNumber(u, 'input_tokens')
    usage.output += readNumber(u, 'output_tokens')
    usage.cached += readNumber(u, 'cached_input_tokens')
    usage.seen = true
  }
  if (record.type === 'error' && typeof record.message === 'string') failures.push(record.message)
  if (record.type === 'turn.failed' && record.error && typeof record.error === 'object') {
    const message = (record.error as Record<string, unknown>).message
    if (typeof message === 'string') failures.push(message)
  }
}

function killTree(pid: number | undefined) {
  if (!pid) return
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' })
  } else {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {}
  }
}

function statusFromFailure(text: string): number {
  const match = /\b(4\d\d|5\d\d)\b/u.exec(text)
  return match ? Number(match[1]) : 0
}

export async function runCodexExec(input: CodexExecInput): Promise<CodexExecResult> {
  const workDir = await mkdtemp(path.join(tmpdir(), 'contexta-codex-'))
  const codexHome = path.join(workDir, 'home')
  const cwd = path.join(workDir, 'cwd')
  const outputFile = path.join(workDir, 'last-message.txt')
  try {
    await mkdir(codexHome)
    await mkdir(cwd)
    await writeFile(path.join(codexHome, 'config.toml'), codexConfig(input))
    const args = [
      'exec',
      '--json',
      '--ephemeral',
      '--skip-git-repo-check',
      '--sandbox',
      'read-only',
      '--model',
      input.model,
      '--output-last-message',
      outputFile,
      '-',
    ]
    const usage: UsageTotals = { input: 0, output: 0, cached: 0, seen: false }
    const failures: string[] = []
    let stderr = ''
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(process.platform === 'win32' ? 'codex.cmd' : 'codex', args, {
        cwd,
        env: { ...process.env, CODEX_HOME: codexHome, [API_KEY_ENV]: input.apiKey },
        shell: process.platform === 'win32',
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      let buffered = ''
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        buffered += chunk
        let newline = buffered.indexOf('\n')
        while (newline >= 0) {
          collectEvent(buffered.slice(0, newline).trim(), usage, failures)
          buffered = buffered.slice(newline + 1)
          newline = buffered.indexOf('\n')
        }
      })
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk: string) => {
        stderr = `${stderr}${chunk}`.slice(-4000)
      })
      const timer = setTimeout(() => {
        killTree(child.pid)
        reject(new CodexExecError('Codex CLI call timed out'))
      }, input.timeoutMs)
      const onAbort = () => {
        killTree(child.pid)
        reject(new DOMException('The operation was aborted', 'AbortError'))
      }
      input.signal?.addEventListener('abort', onAbort, { once: true })
      child.on('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        input.signal?.removeEventListener('abort', onAbort)
        if (buffered.trim()) collectEvent(buffered.trim(), usage, failures)
        resolve(code)
      })
      child.stdin.end(codexPrompt(input.system, input.prompt), 'utf8')
    })
    const text = await readFile(outputFile, 'utf8').catch(() => '')
    if (exitCode !== 0 || !text.trim()) {
      const detail = (failures.at(-1) ?? stderr.trim().split('\n').at(-1) ?? '').replaceAll(
        input.apiKey,
        '***',
      )
      throw new CodexExecError(
        `Codex CLI exited with code ${exitCode}: ${detail.slice(0, 500)}`,
        statusFromFailure(detail),
      )
    }
    return {
      text,
      usage: usage.seen
        ? { inputTokens: usage.input, outputTokens: usage.output, cacheReadTokens: usage.cached }
        : { inputTokens: null, outputTokens: null, cacheReadTokens: null },
    }
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {})
  }
}
