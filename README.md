# mini-agent

从零实现一个 TypeScript Agent Harness，以项目驱动学习 Agent Runtime。不依赖 LangChain、LangGraph 等 Agent 框架。

当前里程碑：**06 · Production Agent（v0.8.0）**。六个教学里程碑全部实现：本地持久化与恢复、可选 Docker 沙箱、离线评估与 Web 工作台。项目仍是学习完整 Agent Harness 的本地单用户实现，不是面向公网的生产服务。

## 快速开始

需要 Node.js 24+ 和 pnpm。

```bash
git clone https://github.com/oyjt/mini-agent.git
cd mini-agent
pnpm install
cp .env.example .env
```

Windows PowerShell 使用 `Copy-Item .env.example .env`。编辑项目根目录的 .env：

```dotenv
OPENAI_API_KEY=你的 API Key
OPENAI_MODEL=你的模型名称
OPENAI_BASE_URL=https://api.openai.com/v1
```

默认使用 OpenAI Chat Completions API，可配置明确支持 **流式 Function Calling** 的兼容服务。仅向自己信任的模型服务提供 Key 和对话内容。请勿提交 .env。

```bash
pnpm dev
# 或
pnpm chat
```

两个命令均通过 Node.js 的 `--env-file-if-exists=.env` 自动加载配置；已导出的环境变量优先，未创建 .env 时可直接使用环境变量。启动参数、工具名称及协议字段使用英文标准命名，交互提示使用中文。

```bash
pnpm chat "请调用计算器计算 27 乘以 34"
pnpm chat "现在 UTC 时间是多少？"
pnpm chat --chat-only "用一句话解释 Agent Loop"
pnpm chat --max-steps 4 --usage "计算 10 除以 3"
pnpm chat --help
```

输入 /clear 清空会话、/exit 退出，Ctrl+C 取消当前响应。会话驻留内存；失败或取消的轮次不写入历史。流式响应可能已显示部分文本。工具进度显示在 stderr，模型文本输出到 stdout。

`--usage` 请求服务端返回 token 用量；部分兼容服务不支持 `stream_options`，此时可不传。真实 API 请求可能产生费用；测试不使用真实 API Key。

## Agent Loop

```mermaid
flowchart LR
  CLI --> Session[会话管理]
  Session --> Loop[Agent Loop]
  Loop --> Provider[ModelProvider]
  Provider --> Loop
  Loop -->|工具调用| Executor[参数校验与工具执行]
  Executor -->|工具结果| Loop
  Loop -->|最终回答| Session
```

每轮默认最多调用模型 8 次，最多执行 16 个工具调用。模型发出调用请求，运行时决定是否执行：仅白名单里的工具可运行，输入必须通过 Zod 校验。工具错误会作为结构化结果回填，由模型决定修正或回答；协议错误、取消或步数超限终止本轮。

普通 Mini Agent 模式仍只注册两个无副作用工具：calculator（四则运算，不使用 eval）和 current_time（UTC 时间）。需要纯文本对话时使用 `--chat-only`。

## Coding Agent

在已有项目目录中开展代码分析、修改和验证：

```bash
pnpm code
pnpm code --workspace ./src "列出并解释核心模块"
pnpm code --workspace /path/to/project "检查 README，提出一个小修改并验证"
# 等价于 pnpm chat --coding --workspace /path/to/project
```

`pnpm dev`、`pnpm chat` 和 `pnpm agent` 保持原有普通模式，`pnpm code` 显式启用 Coding 模式；所有命令仍从 mini-agent 项目根目录加载 .env。未指定 `--workspace` 时使用当前目录。

| 工具 | 作用 | 权限 |
| --- | --- | --- |
| list_files | 递归列举文件和目录 | 工作区内读取 |
| read_file | 按行分页读取文本 | 工作区内读取 |
| search_files | 字面文本搜索 | 工作区内读取 |
| write_file | 创建新文件，不覆盖旧文件 | 逐次确认 |
| edit_file | 精确替换唯一匹配的文本 | 逐次确认 |
| run_command | 执行程序及参数数组，返回退出码和输出 | 逐次确认 |

每次写入、编辑、执行命令前，终端会展示具体操作；只有输入 `yes` 才允许本次操作，其他输入拒绝。管道或非交互环境默认拒绝这些操作。工具调用被拒绝时，结果会回填模型，不会静默放行。

**安全边界：** 文件工具禁止绝对路径、越界路径、符号链接/硬链接，并跳过常见凭据路径、依赖与构建目录。它不是 OS 沙箱或完整秘密检测器；模型可能接收到所读取的文件内容，请只选择可信的工作区。命令不经 shell 自动解析，但可执行程序仍以当前用户权限运行，能够访问工作区外的资源和网络；请仔细检查每次审批。命令默认仅继承少量系统环境变量、限制输出与运行时长；暂不保证终止整个进程树。当前不支持并发攻击隔离、回滚或持久化。

详细的工具执行链路与测试案例见 [第三阶段学习笔记](docs/03-mini-coding-agent.md)。

## 扩展 Agent

```bash
# 自动发现工作区根目录 AGENTS.md 和 .mini-agent/skills
pnpm code

# 启用示例本地 MCP 服务（启动及每次调用都需要确认）
pnpm code --mcp-config mcp.example.json

# 使用 Skill 并输出工具 Hook 追踪日志
pnpm code --trace "请使用 code-review 技能审查项目"

# 不加载项目指令和 Skills
pnpm code --no-project-context
```

| 扩展 | 说明 |
| --- | --- |
| MCP | 用户显式指定 JSON 配置，使用官方 MCP SDK 连接本地 stdio 服务；工具自动注册为 `mcp_<服务名>_<工具名>` |
| Skills | 发现 `.mini-agent/skills/<name>/SKILL.md` 的 YAML 元数据；模型按需调用 `load_skill` 读取正文 |
| Hooks | 在已校验的工具执行前拦截、执行后观察；通过 TypeScript 接口注册，`--trace` 是内置示例 |
| AGENTS.md | 加载工作区根目录的项目规范，作为低优先级参考资料随首轮用户任务传给模型 |

MCP 配置不会自动从仓库加载，默认不连接服务。每个服务的启动、每次工具调用均需交互确认，非交互模式默认拒绝。项目指令、Skill 正文和外部工具响应不能授予额外权限；当前仅支持可信本地 stdio MCP，不提供远程 HTTP、OAuth、自动安装、MCP Resources 或 Prompts。项目文件和 Skill 内容可能发送给所配置的模型服务，针对不可信工作区建议使用 `--no-project-context`，并仅在确认后读取必要文件。

详见 [第四阶段学习笔记](docs/04-extensible-agent.md)。

## Advanced Agent

```bash
pnpm advanced
pnpm advanced --workspace ./src "规划并审查核心模块"
pnpm advanced --permissions permissions.example.json --trace
pnpm advanced --context-chars 48000
```

`pnpm advanced` 等价于 `pnpm chat --coding --advanced`，保留已有 Coding 与 Extensible 工具；`pnpm dev`、`pnpm chat`、`pnpm code` 的原有模式不变，也继续自动读取 .env。

| 能力 | 实现 |
| --- | --- |
| Context Compaction | 按消息序列化字符预算压缩早期完整轮次，保留系统约束、项目参考资料与可容纳的近期完整工具链 |
| Planning | update_plan / get_plan 管理会话中的计划状态 |
| Subagent | delegate_task 创建独立只读子会话，最多每轮 2 次，每个 4 个模型步骤、5 个工具调用 |
| Permission Policy | 显式选择 allow / ask / deny 配置，deny 优先，支持工具名、前缀及具体程序名 |

权限策略仅收紧工具是否可以执行，不能绕过写文件、编辑、命令和 MCP 原本的审批。子 Agent 继承父权限策略，不共享主会话历史、不允许写入、命令、MCP 或递归委派。其工具与上下文摘要可能增加模型请求费用。字符预算不是精准 Token 计数；压缩是有损的，不能代替持久化或准确审计。

详见 [第五阶段学习笔记](docs/05-advanced-agent.md)。

## Production Agent

### 会话恢复

```bash
pnpm advanced --session my-task
# 退出后使用相同模式、配置和 ID 恢复已完成的会话与计划
pnpm advanced --session my-task
```

不指定 --session 时仍使用临时会话。保存文件位于项目根目录的 .mini-agent-sessions/，已加入 .gitignore，并从工作区文件工具和沙箱快照中排除。历史可能包含用户消息和工具结果，请勿上传或共享该目录。恢复只读取历史，不重放已完成的命令；中断的轮次不自动重试。

### Docker 命令沙箱（可选）

```bash
docker pull node:24-bookworm-slim
pnpm advanced --sandbox docker
```

经逐次审批后，run_command 在无网络、限资源、非 root 的容器中运行，仅挂载工作区的只读文本快照。Docker 不可用时失败，不回退到宿主机。默认非沙箱模式仍遵循前几个阶段的权限；文件创建和编辑仍在真实工作区且需要单独批准。沙箱模式禁止启动宿主机 MCP 服务。

### Web 工作台（ChatGPT 风格）

```bash
pnpm web
# 指定初始会话、只读工作区及端口
pnpm web --session code-review --workspace ./src --port 3000
# 隐私模式：多个临时会话，仅保存在内存
pnpm web --ephemeral
```

打开 **http://127.0.0.1:3000**。基于原生 HTML、Vanilla TypeScript、Vite 与 Tailwind CSS v4 的轻量工作台支持：

- 流式 Markdown、代码块复制、工具逐次状态和真实耗时、任务计划与偏好主题。
- 多会话创建、行内搜索、切换、重命名和需确认的删除；同一运行配置的本地会话可以重启恢复，旧版 Web 会话兼容。
- PC 可折叠侧栏与右侧任务面板，移动端抽屉；失败/停止的未完成轮次不会自动保存。
- API Key 仍只在服务端，Web 仍然只读，不暴露写入、命令、MCP 或授权接口。

前端不依赖 React、shadcn/ui、Radix 或动画框架，Markdown 使用 markdown-it 按需加载。默认本机保存会话，不需要额外指定 ID；可使用 --ephemeral 不落盘。启动会自动编译前端资源并由 Node.js 服务同源提供，可直接使用原有 pnpm web。仅允许本机访问，请勿直接绑定公网。

前端开发：

```bash
# 终端 1：启动本地 Runtime API
pnpm web:api --ephemeral
# 终端 2：启动 Vite 热更新（浏览器访问 http://127.0.0.1:5173）
pnpm web:dev
```

详见 [Web 工作台改造说明](docs/07-web-workbench.md)。

### 离线评估

```bash
pnpm eval
pnpm eval --json
pnpm check
```

离线评估使用 Mock 模型，不产生真实 API 费用；CI 运行类型检查、测试、评估及真实 Docker 隔离验证。详细设计与边界见 [第六阶段学习笔记](docs/06-production-agent.md)。

## 目录结构

```text
src/
  models/     统一模型接口、Chat Completions、SSE 解析
  core/       Agent Loop、多轮会话与历史提交边界
  tools/      工具定义、注册、校验、执行器与内置工具
    coding/   工作区、文件工具、权限审批与命令运行
  extensions/ MCP Client、项目上下文、Skills 和 Hooks
  advanced/   上下文压缩、计划状态、子 Agent 与权限策略
  production/ 会话存储、消息校验、Docker 沙箱、评估
  web/        本地 HTTP 服务、会话管理与公开展示协议
    client/   原生 HTML + TypeScript + Tailwind CSS 工作台
  cli/        命令行入口
tests/        Mock 模型、工具执行和 HTTP 流式集成测试
examples/mcp/ 可运行的 MCP Echo Server
.mini-agent/skills/ 示例 Skill
docs/         学习笔记
```

## 测试

```bash
pnpm test
pnpm typecheck
pnpm check
```

使用 Node.js 内置 TypeScript 类型剥离运行 CLI，Zod 校验工具参数，Vitest 执行测试。真实模型的响应质量和不同供应商的兼容性需要单独验证。

## 路线图

- [x] 01 Mini Chat：模型接口、SSE、CLI、多轮历史、取消、Mock 测试（[学习笔记](docs/01-mini-chat.md)）
- [x] 02 Mini Agent：工具注册、JSON Schema、执行器、Agent Loop、步数限制（[学习笔记](docs/02-mini-agent.md)）
- [x] 03 Mini Coding Agent：受限文件读取/搜索/编辑、明确授权的命令执行（[学习笔记](docs/03-mini-coding-agent.md)）
- [x] 04 Extensible Agent：MCP、Skills、Hooks、AGENTS.md（[学习笔记](docs/04-extensible-agent.md)）
- [x] 05 Advanced Agent：上下文压缩、规划、Subagent、权限策略（[学习笔记](docs/05-advanced-agent.md)）
- [x] 06 Production Agent：持久化、恢复、沙箱、评估与 UI（[学习笔记](docs/06-production-agent.md)）

每个阶段都保持可运行、可验证，避免提前搭建空目录。
