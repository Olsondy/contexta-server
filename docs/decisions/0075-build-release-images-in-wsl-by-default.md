# ADR 0075：默认在 WSL 构建发布镜像，保留服务器组装入口

- 状态：已接受
- 日期：2026-10-18

## 背景

开发机已具备 WSL2 Ubuntu 24.04、Linux Node.js 22、pnpm 10.18.0 和 rootless Podman。与 [ADR 0074](0074-compile-releases-on-the-developer-machine.md) 的旧 macOS 构建机不同，现在能够在本机完成 Linux/amd64 镜像组装，减少目标主机的依赖下载与资源占用。

用户确认保留本机构建上传和服务器构建两种入口，并默认使用 WSL。目标 4GB 主机完整编译曾发生 OOM，备用入口继续使用 ADR 0074 的“开发机编译、服务器组装”，不恢复已证实不可行的服务器 `next build`。

## 决策

- 默认：开发机从干净 tag 生成源码和编译制品，再由 WSL 的 `scripts/release/create-image-release.sh` 组装完整 Linux/amd64 镜像并导出压缩镜像包；上传后服务器只校验、导入和登记版本。
- 备用：上传源码包和编译包，服务器 `build-release.sh --assemble` 仍按锁文件安装 Linux production 依赖并组装镜像；没有镜像元数据的旧 Release 自动走这条路径。
- 两条入口复用相同的 tag、源码/编译 SHA-256、Containerfile 与版本登记格式。一个实际发布版本选择其中一条路径；staging 与 production 必须使用同一 image ID，不分别重建。
- 基础 Node 镜像固定 digest，Node 主版本为 22，pnpm 固定 10.18.0。源码、依赖缓存和 Podman storage 放在 Linux 文件系统；不复用 Windows node_modules。
- 使用 `podman build --format=docker` 和 `podman save --format docker-archive` 保留 HEALTHCHECK；Podman 默认 OCI 构建会忽略该扩展字段。
- 完整镜像为 `contexta-server-vX.Y.Z-image.tar.gz`，沿用源码包/编译包的 manifest 和 checksum sidecar，新增 `IMAGE_ASSET`、`IMAGE_SHA256`、`IMAGE_ID`、`IMAGE_PLATFORM`。导入前检查校验和，导入后检查 image ID、版本/提交标签与平台，全部通过才登记不可变 Release 目录。
- 导入阶段不停止 staging；后续部署、migration、production 人工晋级与回滚规则保持不变。镜像构建/导入成功不代表数据库 readiness 或生产验收通过。
- 构建端不限定为这一台 WSL；任何满足工具版本与 Linux/amd64 平台要求的构建机均可替代。上传机器只需要制品和 SSH 访问权限。

## 后果

- 默认路径的目标服务器不再下载应用依赖或组装镜像，但上传体积增加。
- SSH 私钥、连接配置和本机环境设置不进 Git；脚本、流程和验证边界进 Git。
- 旧 tag 不会被重写。用修正版发布工具验证旧 tag 时，记录应用 commit 和发布工具修正；未来 tag 应包含修正后的脚本。
- 现行操作步骤见[部署流程](../architecture/deployment.md#71-可执行命令)，本次验证范围由[活动路线图](../roadmap/stage-b2-content-generation-agent.md)维护。
