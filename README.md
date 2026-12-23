# mini-agent

从零实现一个 TypeScript Agent Harness，以项目驱动学习 Agent Runtime。无需 LangChain、LangGraph 或其他 Agent 框架。

当前里程碑：**01 · Mini Chat**。先掌握模型交互、SSE 流式输出与多轮会话，再加入工具调用和 Agent Loop。

## 快速开始

需要 Node.js 24+ 与 pnpm。安装依赖并复制配置：

```bash
pnpm install
cp .env.example .env
```

在 .env 中填写模型服务的 API Key 和模型名。默认使用 OpenAI Chat Completions API，也可显式配置兼容的 OPENAI_BASE_URL（请仅使用自己信任的服务）。

```bash
node --env-file=.env src/cli/index.ts
node --env-file=.env src/cli/index.ts "用一句话解释 Agent Loop"
```

或事先设置环境变量，使用 `pnpm chat`。支持 `--model`、`--system`、`--usage`、`--help`。交互模式输入 /clear 清空历史、/exit 退出。Ctrl+C 取消当前响应。会话仅驻留内存；失败或取消的轮次不写入历史。流式响应可能包含部分已显示文本。

`--usage` 请求服务端输出 token 用量；并非所有兼容服务都支持 `stream_options`，此时不传该选项即可。当前仅支持文本输出、不启用工具或自动调用。API 请求可能产生费用；测试不需要 API Key。

## 结构

```text
src/
  models/     ModelProvider、Chat Completions、SSE 解析
  core/       ChatSession（多轮上下文与提交边界）
  cli/        交互式命令行
tests/        Mock 模型与 HTTP 流式测试
docs/         学习笔记与路线图
```

```mermaid
flowchart LR
  CLI --> Session[ChatSession]
  Session --> Provider[ModelProvider]
  Provider --> OpenAI[OpenAI-compatible provider]
  OpenAI --> SSE[SSE decoder]
```

## 测试

```bash
pnpm test
pnpm typecheck
pnpm check
```

使用 Node.js 自带的 TypeScript 类型剥离直接运行 CLI，Vitest 用于测试。运行时零第三方依赖。

## 路线图

- [x] 01 Mini Chat：模型抽象、SSE、CLI、多轮历史、取消、Mock 测试
- [ ] 02 Mini Agent：Tool Registry、JSON Schema、Tool Executor、Agent Loop、步数限制
- [ ] 03 Mini Coding Agent：受限文件读取/搜索/编辑、明确授权的命令执行
- [ ] 04 Extensible Agent：MCP、Skills、Hooks、AGENTS.md
- [ ] 05 Advanced Agent：上下文压缩、规划、Subagent、权限策略
- [ ] 06 Production Agent：持久化、恢复、沙箱、评估与 UI

每个阶段都保持可运行、可验证，避免提前搭建空目录。详见 [第一阶段学习笔记](docs/01-mini-chat.md)。
