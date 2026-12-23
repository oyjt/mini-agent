# Web 工作台改造（v0.7）

在六个 Agent Runtime 学习阶段完成后，按 ChatGPT 风格原型改造用户界面。前端和运行时仍分层，不用 AI SDK 代替已有 Agent Loop。

## 使用方式

```bash
pnpm install
pnpm web
pnpm web --workspace ./src --session review --port 3000
pnpm web --ephemeral
```

打开 http://127.0.0.1:3000。Web 默认本地保存多会话（.mini-agent-sessions/），可用 --ephemeral 仅保留内存会话；--session 指定启动时选中的会话，--usage 让支持的模型返回 Token 用量（没有返回时 UI 明确显示未返回）。重启采用同一运行配置，旧版 Web 会话也可恢复。

开发时分别启动 pnpm web:api --ephemeral 和 pnpm web:dev；访问 http://127.0.0.1:5173。Vite 只代理本机 /api，请求源明确匹配该开发地址才转发同源头，其他源仍由后端拒绝。生产构建由 pnpm web:build 生成，pnpm web 自动构建并由 Node HTTP 同源提供；不必启动 Vite。

## 组件与视觉

- 左侧会话：创建、搜索、切换与工作区；当前会话可从顶部菜单重命名、清空或确认删除。
- 中央对话：真实 NDJSON 流式文本，Markdown/GFM、代码复制、工具记录折叠、停止生成与回到底部。
- 右侧计划：实时计划状态、完成率、工具次数、运行时间与模型已返回的 Token 数据；可收起。移动端使用 Sheet 抽屉。
- 浅/深色主题使用 Tailwind CSS v4 语义变量，主题偏好存 LocalStorage；其余历史由本地服务保存。

shadcn/ui 的 Button、Badge、Textarea、Dialog、Sheet、DropdownMenu、Collapsible 组件从官方 new-york registry 获取并按本项目需要调整，使用 Radix primitives。图标使用 Lucide，Markdown 独立按需加载。首版只使用 CSS 轻量过渡，不引入 Motion；今后若有复杂布局动画，再按需引入并尊重 reduced-motion 偏好。

## 服务端职责

- WebSessionManager 为每个会话创建独立的 ChatSession、PlanStore 与 SubagentRunner。通过 SessionStore 的运行范围过滤历史，不能误读其他 CLI、工作区或模型的会话；切换前获取目标锁，关闭旧锁。持久化仍采用上一阶段版本化、校验与原子保存。
- 真实工具开始/结束事件保留同一调用 ID、执行步骤、成功/失败与测量耗时。只返回安全摘要（如允许的相对路径或计算运算类型），不传输原始参数、工具输出或模型密钥。
- UI 展示历史与用于模型的上下文独立：完成的 Web 轮次保存文本及工具事件；最多保留最近 80 轮和约 400 KiB 展示数据（核心消息仍受上下文预算控制），压缩后不伪造旧工具耗时。早期旧格式会话从已有完整工具链恢复显示。
- 同一 Web 服务全局串行执行；运行时禁止切换、清空或删除。请求携带当前会话 ID，防止旧页面将任务误发到新会话。取消使用 AbortController，未完成的轮次不保存。
- 仍仅监听 127.0.0.1，检查 Host/Origin 和请求体大小。只提供 Vite 规定的静态构建资源，禁止任意文件访问。shadcn/Radix 定位需内联 CSS，但 CSP 不允许内联脚本；Markdown 禁止原始 HTML、禁止自动加载远程图片。API Key 仍由后端环境变量读取，Web 仍只读，不提供命令、修改文件、MCP 或审批接口。

## 验证

pnpm check 同时检查前后端 TypeScript、构建 React UI、运行单元/HTTP 集成测试及离线评估。测试验证多会话 CRUD、重启恢复、同源限制、旧格式兼容、工具事件脱敏及取消。真实 CLI 和 Docker 能力保持原实现。

后续可扩展模型配置管理、结构化事件索引、用户认证和真正的多用户隔离。当前依然是本地单用户学习项目，不推荐公网部署。
