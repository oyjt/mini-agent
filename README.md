# mini-agent

从零实现一个 TypeScript Agent Harness，以项目驱动学习 Agent Runtime。不依赖 LangChain、LangGraph 等 Agent 框架。

当前里程碑：**02 · Mini Agent**。模型交互、多轮会话、流式输出、工具调用和有界 Agent Loop 已实现。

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

当前只有两个无副作用内置工具：calculator（四则运算，不使用 eval）和 current_time（UTC 时间）。不支持任意命令、文件或网络工具。需要纯文本对话时使用 `--chat-only`。

## 目录结构

```text
src/
  models/     统一模型接口、Chat Completions、SSE 解析
  core/       Agent Loop、多轮会话与历史提交边界
  tools/      工具定义、注册、校验、执行器与内置工具
  cli/        命令行入口
tests/        Mock 模型、工具执行和 HTTP 流式集成测试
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
- [ ] 03 Mini Coding Agent：受限文件读取/搜索/编辑、明确授权的命令执行
- [ ] 04 Extensible Agent：MCP、Skills、Hooks、AGENTS.md
- [ ] 05 Advanced Agent：上下文压缩、规划、Subagent、权限策略
- [ ] 06 Production Agent：持久化、恢复、沙箱、评估与 UI

每个阶段都保持可运行、可验证，避免提前搭建空目录。
