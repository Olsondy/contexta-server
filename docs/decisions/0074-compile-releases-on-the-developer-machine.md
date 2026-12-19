# ADR 0074：在开发机编译 Application Release，服务器只组装镜像

- 状态：已接受
- 日期：2026-10-18

> 2026-10-18 后续修订：[ADR 0075](0075-build-release-images-in-wsl-by-default.md) 将完整镜像的默认组装位置移到 WSL；本 ADR 的开发机编译及服务器组装路径保留为备用。

> 2026-11-02：CSP 改由请求入口根据已校验的运行时环境生成，以读取各环境的对象存储媒体 Origin；下文 `CONTEXTA_SECURE_BUILD=true` 不再使用。开发机编译与同一制品晋级规则不变，当前步骤见[部署流程](../architecture/deployment.md)。

## 背景

[ADR 0036](0036-adopt-single-host-staged-artifact-deployment.md) 让服务器从源码 Release 在受限 Podman builder 中构建一次 OCI 镜像，并要求上线前在 4GB 目标主机做构建压力测试。2026-10-18 的首次实机构建证明该路径不可行：

- builder 上限 1408MB、Node heap 1152MB 时，`next build` 先在内置 TypeScript 检查 OOM；跳过类型检查后，Webpack 编译本身仍 OOM。
- 开发机实测同一构建峰值 RSS 约 3.18GB，开启 `experimental.webpackMemoryOptimizations` 后仍在 1152MB heap 下 OOM。目标主机总内存 3.8GB，还要同时运行 production、PostgreSQL 与 Garage。
- 开发机为 Intel macOS 12，当前 Podman 与 Docker Desktop 均不支持，无法在开发机构建 OCI 镜像。

ADR 0036 否决“开发机直接构建 Linux runtime 包”的理由是 macOS 原生依赖与 Linux 不兼容。本决策只在开发机产出与平台无关的 JS 编译结果，原生依赖仍在 Linux 中安装，因此不受该理由影响。

## 决策

- `scripts/release/create-source-release.sh` 在生成源码 asset 后，从该 asset 解出的干净源码用 Node.js 22 执行 `pnpm install --frozen-lockfile` 与 `pnpm build`，构建参数沿用原 Containerfile（`APP_ENV=local`、`CONTEXTA_SECURE_BUILD=true` 与非密钥占位值），类型检查照常执行。
- 编译结果只包含 `.next/standalone` 与 `dist`，打包为 `contexta-server-vX.Y.Z-build.tar.gz`，与源码 asset 一起写入同一个 `.sha256` 与 manifest（`BUILD_ASSET`、`BUILD_SHA256`、`BUILD_NODE`），随 GitHub Release 发布并经 SCP 上传。
- `build-release.sh` 同时校验两个 asset 的 SHA-256、build asset 的条目白名单与 `.env*` 门禁，把编译结果解到构建上下文 `.prebuilt/`。Containerfile 不再运行 `next build`：deps stage 在 Linux 中按锁文件安装 production 依赖，runtime stage 复制编译结果、migration 与这些依赖。
- 镜像仍只在服务器构建一次，staging 验收后 production 复用同一 digest；回滚、镜像保留与晋级流程不变。

## 对既有决策的影响

- 修订 ADR 0036 的“服务器使用多阶段 Containerfile 构建 OCI 镜像，构建依赖只存在于镜像构建阶段”：编译改在开发机完成，服务器只做依赖安装与镜像组装。ADR 0036 其余结论不变。
- 撤回 v0.1.2 为服务器构建加入的 `CONTEXTA_SKIP_BUILD_TYPECHECK` 开关。

## 被否决的方案

- 升级服务器到 8GB 继续服务器编译：增加持续成本，且每次构建仍与 production 争用 CPU 与内存。
- 构建期间停止 production：每次发布都有停机，OOM 时可能连带 PostgreSQL。
- 开发机安装旧版 Podman 4.x + QEMU 构建完整镜像：旧版不再维护，在 macOS 12 上的可用性不确定。
- GitHub Actions 构建镜像：可行，但引入 CI 依赖和下载中转；需要时可在不改变服务器组装流程的前提下替换开发机编译步骤。

## 后果

- 开发机需要 PATH 上的 Node.js 22：macOS 用 `n exec <已安装的 22.x> bash scripts/release/create-source-release.sh vX.Y.Z`，WSL 或 Linux 直接执行。2026-10-18 在 i7-6820HQ 开发机上编译（含类型检查）约 170 秒，build asset 约 39MB。
- 编译结果在开发机产生，可复现性依赖锁文件、固定 Node 主版本和从源码 asset 构建；不读取工作区 `.env`。
- 服务器构建只剩 production 依赖安装与镜像组装：同日目标主机实测约 130 秒，主机内存峰值 1.27GB、未使用 swap；镜像约 883MB，Web 启动后约 92MB。
