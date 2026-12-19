# Client API 请求与错误日志

`/api/v1` 的业务请求使用 `withClientApiLogging` 包裹 Route Handler，每次完成时向现有 Pino 标准输出写入一条 JSON 日志。日志用于定位请求失败、数据库错误和契约校验问题；不新增日志数据库或外部采集服务。`OPTIONS` 预检不记录，管理端、Worker 和健康探针仍使用各自既有日志路径。

## 每次请求记录什么

| 字段 | 用途 |
| --- | --- |
| `event` | 固定为 `client_api_request`，便于筛选 |
| `service`、`environment`、`time` | 由共享 logger 写入服务、环境和时间 |
| `requestId` | 与响应头 `x-request-id`、JSON 响应中的 `requestId` 一致 |
| `request.method`、`request.path` | HTTP 方法和不含 query string 的路径 |
| `request.queryKeys` | 查询参数名称，不记录查询值 |
| `request.contentType` | 请求媒体类型；不复制其余请求头 |
| `response.status`、`response.contentType` | 响应状态和媒体类型 |
| `durationMs` | 路由入口到生成响应的应用耗时，不含网络传输与日志预览耗时 |

成功请求使用 `info`，4xx 使用 `warn`，5xx 使用 `error`。默认 `LOG_LEVEL=info` 保留这三类；调成 `warn` 会丢失成功请求摘要。正常响应的内容、登录凭据、图片和音频不写入日志，成功日志不会复制或解析响应 body。

## 失败时补充什么

- `response.body`：错误码、公开错误文案、请求 ID，以及允许的错误细节，例如字段名称和当前版本号。
- `error`：异常名称、脱敏后的异常文案、业务或数据库 `errorCode`、调用位置 `frames`，最多四层异常链 `cause`。
- Zod 校验错误只记录字段路径、校验规则和预期类型，不序列化原始错误对象中的输入值、枚举候选值或自定义校验文案。
- 响应契约失败保留 `ClientApiContractViolationError → ZodError`，可以区分服务端输出错误与客户端输入错误；客户端仍只得到原有 `INTERNAL_ERROR`。
- PostgreSQL 错误可记录 `schema`、`table`、`column`、`constraint`、`routine` 和错误码。Drizzle 包装错误中的 SQL、参数，以及 PostgreSQL 的 `detail`、`where` 等扩展数据不写入日志。

请求体采用白名单：目前只对失败的 `POST /api/v1/training-sessions/{sessionId}/events` 记录 `type`、`clientEventId`、`expectedSessionVersion`、`questionId` 和答案的 `kind`、`selectedOptionId`、`value`。其他属性全部忽略。此白名单能直接定位非 UUID 事件 ID、错误版本号和选项 ID，同时不采集登录、手机号或上传请求体。

预览最多读取 8 KiB，最多等待 200ms；超限、流读取失败或 JSON 无法解析时只记省略原因。读取使用流副本，不消费业务 Handler 的请求或响应。异常文本复用公共 Bearer 和手机号脱敏，并移除 URL、常见凭据赋值和邮箱；不会依赖 Pino 的属性名脱敏去清洗整段 SQL。增加日志字段时继续采用显式白名单，不直接打印 `Request`、`Response`、原始 `Error`、全部 headers 或 body。

以下为非真实请求的 422 日志摘录：

```json
{
  "event": "client_api_request",
  "requestId": "req_example",
  "request": {
    "method": "POST",
    "path": "/api/v1/training-sessions/example/events",
    "body": { "type": "answer", "clientEventId": "timestamp-random" }
  },
  "response": {
    "status": 422,
    "body": { "code": "INVALID_REQUEST", "details": { "fields": ["clientEventId"] } }
  },
  "error": { "errorCode": "INVALID_INPUT", "fields": ["clientEventId"] },
  "durationMs": 12.5
}
```

## 本地和线上排查

本地运行 `pnpm dev`，在现有 Next.js 状态行之外会出现上述 JSON 日志。重现失败后，先按接口路径查看 `response.status`、`error.message` 和 `error.cause`；字段问题看 `error.fields` 或 `error.issues`，数据库问题看异常链中的 `errorCode`、表名、列名和调用位置。

Client 报告问题时保留响应中的 `requestId`、失败时间和接口路径；不需要复制 Authorization 或 Cookie。再按 `requestId` 查同一请求的完整记录。服务端生成 request ID，不直接信任客户端传入的 ID。

线上复用现有 rootless Podman 与 journald。以 `contexta` 用户查看 production 最近半小时日志：

```bash
podman logs --since 30m contexta-production-web 2>&1 | rg 'req_example'
```

持续观察业务请求：

```bash
podman logs --follow --since 5m contexta-production-web 2>&1 | rg 'client_api_request'
```

staging 使用 `contexta-staging-web`。切换运维用户、journald 总量约束和 Nginx 轮转规则见[部署流程](deployment.md#9-启动健康与日常维护)：应用日志进入现有 journald，总量约束为 1GB，并非固定保留天数；Nginx 日志独立保留 14 天。出现问题应及时按时间和 request ID 提取所需记录。Worker、Nginx 和 Provider 调用尚未建立同一请求的跨进程追踪链，现阶段也未接入外部集中检索或告警。本实现需随应用制品部署后才会在对应线上环境生效，真实主机验收另行记录。

代码入口：[路由日志边界](../../src/modules/client-api/request-logging.ts)、[异常诊断白名单](../../src/modules/client-api/error-diagnostics.ts)、[错误响应转换](../../src/modules/client-api/http.ts)。
