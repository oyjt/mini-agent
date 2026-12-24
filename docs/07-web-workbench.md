# Web 工作台（v0.8：轻量化版本）

在六个 Agent Runtime 学习阶段完成后，Web 工作台采用 ChatGPT 风格。v0.7 曾使用 React、shadcn/ui 和 Radix 组件；v0.8 回归原生 HTML、Vanilla TypeScript 和 Tailwind CSS v4，保留 Vite 作为编译、构建及开发时热更新工具，不引入前端运行时框架。重点仍是学习 Agent Runtime。

## 使用方式

```bash
pnpm install
pnpm web
pnpm web --workspace ./src --session review --port 3000
pnpm web --ephemeral
```

打开 http://127.0.0.1:3000。Web 默认保存本机多会话；--ephemeral 只保留内存会话，--session 指定初始会话，--usage 让支持的模型提供 Token 用量。旧版 Web 会话直接兼容，无需数据迁移。

开发时分别启动 pnpm web:api --ephemeral 和 pnpm web:dev，浏览器打开 http://127.0.0.1:5173。Vite 只转发本机 /api，请求源明确匹配开发地址才重写同源头，其他源仍由后端拒绝。pnpm web 自动构建静态资源并使用现有 Node HTTP 服务，不需要额外开发服务器或部署框架。

## 界面取舍

保留真实 Agent 功能：

- 会话侧栏：新建、行内搜索、切换、重命名、确认删除，支持重启恢复。
- 对话：流式 Markdown、代码/回答复制、工具轨迹、状态与耗时、停止生成、未保存轮次提示。
- 可收起的任务计划：状态、完成率、工具调用数和实际耗时；只有模型返回 Token 或发生压缩时才展示相关信息。
- 浅色、深色与移动端布局，使用本地主题偏好。

精简重复功能：

- 移除独立设置弹窗、伪模型选择与重复工作区上下文入口；模型及工作区只由服务端配置并直接展示。
- 移除搜索对话框，改为侧栏行内筛选；仍支持 Ctrl/⌘ + K。
- 移除单独的清空会话按钮，新建/确认删除已覆盖主要场景；保留原有 /api/reset 供兼容调用。
- 移除总是空白的 Token、零压缩统计卡，仅在真实数据存在时显示。

## 前端实现

```text
src/web/client/
  index.html          原生布局、SVG 图标、dialog 与 template
  vite.config.ts      Vite 与 Tailwind CSS 构建/本地代理
  src/
    main.ts           会话与流式状态、事件委托
    api.ts            HTTP/NDJSON 分片解析
    view.ts           原生 DOM 局部更新、历史轮次和工具记录
    dom.ts            小型 DOM 与格式化辅助
    markdown.ts       按需加载的 Markdown 解析
    index.css         Tailwind CSS 语义主题与少量样式
```

UI 仅使用原生 dialog、details、template 等浏览器能力。Markdown 由 markdown-it 解析，禁用原始 HTML、远程图片加载及危险链接；代码块语言名和内容转义。首次回复才下载 Markdown 模块，流式内容只更新当前轮次，不重复渲染历史。

对比 v0.7 的实测 Vite 构建，首屏 JS 从约 400 KB 降至约 18 KB（gzip 从约 127 KB 降至约 7 KB）；Markdown 模块从约 164 KB 降至约 102 KB 并保持按需加载。无需 React、React DOM、shadcn/ui、Radix、Lucide 或 Motion。样式构建仍由 Tailwind CSS v4 完成。

## 服务端职责及安全边界

- WebSessionManager 为每个会话创建独立的 ChatSession、PlanStore 与 SubagentRunner。通过 SessionStore 的运行范围过滤历史，不能误读其他 CLI、工作区或模型的会话；切换前获取目标锁，关闭旧锁。持久化采用版本化、校验与原子保存。
- 真实工具开始/结束事件保留同一调用 ID、执行步骤、成功/失败与测量耗时。仅返回安全摘要，不传输原始参数、工具输出或模型密钥。
- UI 展示历史与模型上下文独立：完成的 Web 轮次保存文本及工具事件，最多保留最近 80 轮和约 400 KiB 展示数据，早期旧格式会话从完整工具链恢复显示。
- 同一 Web 服务串行执行；运行时禁止会话切换和删除。请求携带会话 ID，防止旧页面将任务误发到新会话。取消使用 AbortController，未完成的轮次不保存。
- 仅监听 127.0.0.1，检查 Host/Origin 和请求体，禁止任意静态路径访问。CSP 恢复严格同源脚本和样式，无需允许内联样式。API Key 仍由服务端环境变量读取；Web 只读，不提供命令、写入、MCP 或授权操作。

## 验证

pnpm check 检查前后端 TypeScript、构建静态 UI、运行单元/HTTP 集成测试及离线评估。测试覆盖多会话 CRUD、重启恢复、同源限制、旧格式兼容、工具摘要脱敏、取消和 Markdown 安全边界。真实浏览器验证桌面及移动端流式回复、工具及计划、取消、会话操作和主题。CLI 与 Docker 能力保持原实现。

当前是本地单用户学习项目，不推荐直接公网部署。
