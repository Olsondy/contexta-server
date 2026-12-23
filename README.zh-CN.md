<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/brand/edition-loom-quill-thread-dark.svg" />
    <img src="public/brand/edition-loom-quill-thread-light.svg" alt="Edition Loom" width="96" />
  </picture>
</p>

<h1 align="center">Edition Loom</h1>
<p align="center"><strong>Content Operations Studio · 内容运营工作室</strong></p>
<p align="center"><a href="README.md">English</a> · 简体中文</p>

Edition Loom 是 AI 辅助的内容运营工作室：内容生成 Agent 依据人工确认的方案起草内容，编辑审核后以版本化方式发布，全部在同一个工作空间中完成。目前已接入的内容领域是英语单词练习。

`contexta-server` 包含运营工作室、后台 Worker，以及为英语语境练习微信小程序 **Contexta｜语境自修** 提供的版本化 REST API。

## 工作流程

```mermaid
flowchart LR
    A[基础词条] --> B[人工确认内容方案]
    B --> C[草稿版本]
    C --> D[人工审核]
    D --> E[词本发布版本]
    E --> F[客户端读取]
```

- **内容规划。** 通过内容运营助手确定学习用途、内容主题、目标词条和生成要求。
- **草稿生成。** 后台 Worker 执行已经确认的内容方案，生成并校验语境阅读、练习题等候选内容。
- **审核发布。** 编辑人员修订草稿，审核人员批准内容版本，有权限的发布人员激活不可变的词本发布版本。符合发布规则的历史版本可以重新激活，从而完成回滚。
- **学习内容交付。** Client API 提供已发布的词条、阅读、练习题及可用音频，同时支持学习账户与进度同步。客户端在学习时只读取冻结内容，不调用模型。

## 快速开始

需要 **Node.js 22**、**pnpm 10.18**、本地 **PostgreSQL**（推荐 17）、Bash、Python 3 和 OpenSSL。请先启动 PostgreSQL，并确保当前操作系统账户能够通过本地 Unix socket 管理数据库。

### 1. 克隆并初始化

```bash
git clone https://github.com/Olsondy/contexta-server.git
cd contexta-server
pnpm install --frozen-lockfile
```

macOS（使用 Homebrew）：

```bash
brew services start postgresql@17
pnpm db:bootstrap
```

Linux（PostgreSQL 已启动且 `pg_config` 位于 `PATH` 中）：

```bash
POSTGRES_BIN="$(pg_config --bindir)" pnpm db:bootstrap
```

初始化脚本会创建数据库、执行迁移并生成本地配置。开发环境可以在工作室中添加 Mock 内容生成服务，不配置模型 API Key 也能体验。

### 2. 创建管理员

```bash
cp deploy/host/admin-bootstrap.env.example .local/admin-bootstrap.env
```

编辑 `.local/admin-bootstrap.env`，填写自己的邮箱以及至少 12 位的密码，然后执行：

```bash
pnpm admin:bootstrap
```

### 3. 启动工作室

在一个终端运行：

```bash
pnpm dev
```

在另一个终端运行：

```bash
pnpm dev:worker
```

打开 [http://127.0.0.1:3100/dashboard](http://127.0.0.1:3100/dashboard)，使用刚创建的管理员账户登录。

更多数据库初始化细节见[本地数据库指南](scripts/db/README.md)，服务器部署见[部署指南](docs/architecture/deployment.md)。

## 仓库结构

| 路径 | 职责 |
| --- | --- |
| `src/app/` | 运营工作室页面和 Client API 路由 |
| `src/modules/` | 内容运营、领域服务和 Provider Adapter |
| `src/components/` | 工作室 UI 组件 |
| `src/worker/` | 后台任务执行 |
| `src/db/`、`drizzle/` | PostgreSQL Schema 与版本化迁移 |
| `services/` | 可选的独立 TTS 和 CLI Bridge Provider |
| `resources/`、`public/` | 内容素材和静态资源 |
| `scripts/`、`test/` | 开发工具与自动化测试 |
| `deploy/` | 单机部署所需的容器、反向代理与主机模板 |
| `docs/` | 架构、API 契约、设计规范与决策记录 |

技术栈包括 Next.js、React、TypeScript、Tailwind CSS、Base UI、AI SDK、PostgreSQL、Drizzle ORM 和 Better Auth。

## 许可证

源代码采用 [MIT License](LICENSE)。第三方组件与素材的许可见[第三方声明](THIRD_PARTY_NOTICES.md)。
