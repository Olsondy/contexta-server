# ADR 0003：管理端采用分层状态管理

- 状态：已接受
- 日期：2026-08-13

## 背景

Next.js 管理端以服务端数据为主。若默认把数据库事实复制进 Redux 或 Zustand，会增加 hydration、缓存失效和权限过期后的同步复杂度。当前结构化表单和列表尚无复杂跨路由草稿需求。

## 决策

- Server Components 和数据库承载服务端事实；
- URL 承载筛选、排序、Tab 和分页；
- React Hook Form 承载结构化表单；
- React 局部 state 承载弹窗、选择和展开；
- Context/Cookie 承载主题等少量应用偏好；
- 第一阶段不引入 Redux 或 Zustand；
- 任务轮询和客户端服务端缓存出现后评估 TanStack Query；
- 跨路由草稿、离线编辑或 Undo/Redo 出现后评估 Zustand。

## 后果

状态位置更贴近事实来源，减少重复缓存。后续引入状态库必须基于真实需求并记录新的架构决定。
