# 06 · Production Agent

本阶段补齐会话保存与恢复、隔离执行、离线评估和 Web 工作台。这里的 Production 指生产化基础能力，不代表已经具备公网多用户服务所需的完整安全与运维体系。

```mermaid
flowchart LR
  CLI --> Session[ChatSession]
  Web[本机 Web UI] --> HTTP[HTTP + NDJSON]
  HTTP --> Session
  Session --> Loop[AgentLoop]
  Session --> Store[SessionStore：本地原子保存]
  Loop --> Executor[ToolExecutor + 权限策略]
  Executor --> Read[只读工具]
  Executor -->|逐次审批| Coding[写入 / 编辑]
  Executor -->|逐次审批| Sandbox[可选 Docker 沙箱]
  Eval[离线评估] --> Session
```

## 1. 本地会话持久化

```bash
pnpm advanced --session demo
# 输入任务，完成后退出。重新运行同一命令即可恢复。
pnpm advanced --session demo
```

SessionStore 以显式会话 ID 索引 .mini-agent-sessions/ 中的 JSON 文件；CLI 默认不持久化；v0.7 Web 默认保存本地会话，可用 --ephemeral 禁用。记录版本、运行范围指纹、时间、完整历史和计划，最大 2 MiB。运行范围包含模式、工作区、模型、系统指令、项目上下文及 CLI 工具定义等；配置不同应使用新的 ID。CLI 与 Web 会话使用不同范围，不自动互相导入。

每个成功轮次及 /clear 后保存：先写入权限为 0600 的临时文件并同步，再原子重命名替换上一个版本。本机独占锁阻止两个实例同时操作同一 ID；正常退出释放锁，旧 PID 已退出时尝试恢复锁。如 PID 被复用或锁损坏，应先确认旧进程已停止，再手动删除对应 .lock 文件。崩溃残留的 .tmp 文件可在确认进程停止后清理。

恢复前校验版本、范围、消息结构、工具调用与结果配对、计划状态和 system 指令。只恢复已完成的对话轮次，不复跑工具、命令或未完成的任务。文件损坏或范围不匹配不会自动覆盖。失败轮次的文件副作用不自动回滚；模型可能未记录已执行动作，恢复后先确认实际状态，不应直接重复危险操作。当前是本机单用户 JSON 存储，不是数据库、加密保险库或分布式事务；历史可能包含敏感内容。

## 2. Docker 命令沙箱

```bash
docker pull node:24-bookworm-slim
pnpm advanced --sandbox docker
```

默认仍使用第三阶段的宿主机命令模式；显式指定 --sandbox docker 后，run_command 经用户逐次确认，生成工作区文本快照并使用本机 Docker 运行容器。Docker 不可用、远程上下文或镜像未准备好时失败，不回退至宿主机。沙箱模式不允许同时加载宿主 MCP 服务。

- 使用 Workspace 检查复制允许的 UTF-8 文本文件，跳过链接、受保护路径、依赖目录及二进制/超大文件；最多遍历 2000 条目、总内容 4 MiB。快照不包含会话目录、.env 等已知敏感路径，但不是完整的秘密扫描器。
- 固定官方 Node 24 slim 镜像，禁止自动拉取；模型参数位于镜像之后或作为 entrypoint 值，不覆盖 Docker 隔离设置。
- 禁用网络、根文件系统只读、只读工作区快照、独立 32 MiB /tmp、非 root 用户、删除 capabilities、禁止提权。
- CPU 1 核、内存 256 MiB、进程数 128；已有时长和输出限制继续生效。
- 正常退出自动移除容器，超时或取消也尝试删除随机容器名并清理快照；清理无法确认时报告容器名。宿主机或 Docker daemon 崩溃后需检查残留。

快照不可写回宿主仓库，不自动安装 node_modules，不适合直接执行所有项目测试。真实文件修改仍通过独立批准的 write_file/edit_file 工具执行。Docker 隔离不是绝对安全界限，需信任本地 Docker、镜像和宿主机；更高安全需求应进一步隔离虚拟机、固定并审核镜像摘要、实施严格资源及网络策略。

参考：[Docker run 参数](https://docs.docker.com/reference/cli/docker/container/run/)。

## 3. Web 工作台

```bash
pnpm web --session web-demo
pnpm web --workspace ./src --session review --port 3000
```

访问 http://127.0.0.1:3000。第六阶段初版采用原生 Node HTTP、HTML/CSS/JavaScript；v0.8 轻量化为原生 HTML、Vanilla TypeScript、Vite 和 Tailwind CSS，见 [Web 工作台改造说明](07-web-workbench.md)。/api/state 提供已提交消息及计划，/api/chat 通过 NDJSON 流式传输文本、工具状态和完成事件，/api/reset 清空会话。停止按钮中断请求并取消模型流；页面重新加载时从已提交历史恢复。服务器一次只处理一轮请求。

模型凭据只在服务端环境变量中，API 不返回真实 Key。仅监听 127.0.0.1，校验 Host、Origin、请求类型和体积，禁止跨站调用，使用 CSP 及 textContent 渲染（不执行模型输出 HTML）。Web 默认内置计算、时间、规划和只读委派，指定工作区后可启用文件读取/搜索及项目指令；不注册写入、命令、MCP 或批准工具。不要公开此端口；多人远程使用还需认证、会话隔离、限流、审计、安全存储与 TLS。

## 4. 评估体系

```bash
pnpm eval
pnpm eval --json
```

五项可复现的离线任务检查工具回填、权限拒绝、计划更新、上下文压缩、持久化与恢复。每项输出通过状态和耗时，失败时非零退出。这不是供应商模型质量评测；真实模型评估需另行定义数据集、评分器及费用预算。

## 5. 验证

```bash
pnpm check
# 本机 Docker 准备好镜像时：
RUN_DOCKER_SANDBOX_TEST=1 pnpm exec vitest run tests/production.test.ts
```

测试覆盖会话锁、配置校验、损坏文件、工具链完整性、受保护路径、Docker 固定参数、快照过滤、无 Docker 时拒绝、同源 Web 流式 API、清空会话与离线评估。GitHub Actions 明确准备 Node 镜像并运行真实容器测试，验证 .env 不可见、快照不可写。

六个学习里程碑至此完成。进一步优化：更精确的 token 管理、日志与追踪、可恢复任务队列、远程 MCP、强化隔离、多用户认证和真实模型评估。
