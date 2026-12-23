# 03 · Mini Coding Agent

## 本阶段目标

把第二阶段的通用工具调用循环变成能够理解、修改并验证代码的 Coding Agent。依然使用原生 Node.js、TypeScript 和 Zod，不引入上层 Agent 框架，不改变 ModelProvider 协议。

## 运行与体验

```bash
pnpm code --workspace ./src
```

可以在交互终端输入：

1. 列出工作区文件，解释 Agent Loop 的运行方式。
2. 搜索某个函数的定义和引用位置。
3. 尝试创建一个示例文本文件，检查终端显示的文件路径和内容，再输入 yes。
4. 提出一次精确文本修改，阅读旧内容与新内容，再决定是否授权。
5. 在项目根目录启动 Coding 模式，要求运行 node --version 或 pnpm test，核实程序、参数及工作目录后确认。

非交互模式适合只读分析，例如 `pnpm code --workspace ./src "总结目录结构"`；写入和命令执行默认拒绝。普通 `pnpm chat` 不会暴露 Coding 工具。

## 架构

```mermaid
flowchart TD
  CLI[CLI：选择工作区和权限确认] --> Session[ChatSession]
  Session --> Loop[AgentLoop]
  Loop --> Model[ModelProvider]
  Model -->|工具调用| Loop
  Loop --> Executor[ToolExecutor：JSON 与 Schema 校验]
  Executor --> Registry[ToolRegistry]
  Registry --> Read[读取 / 列举 / 搜索]
  Registry --> Guard[逐次审批]
  Read --> Workspace[Workspace：路径与文件检查]
  Guard -->|允许创建或编辑| Workspace
  Guard -->|允许命令| Process[子进程]
  Guard -->|拒绝| Result[结构化工具结果]
  Workspace --> Result
  Process --> Result
  Result --> Loop
```

- Workspace：固定真实根目录，逐级检查相对路径，拒绝链接和特殊文件。限制文件体积和结果数量，避免将整个代码仓库灌入上下文。
- Coding Registry：复用第二阶段的工具注册、Zod Schema 与执行器；工具名称和参数是模型可见的协议。
- PermissionRequest：代表具体审批对象，包含目标文件及内容，或工作目录、程序、参数和超时。审批器独立于模型，默认拒绝。
- Command Runner：使用 spawn 的参数数组直接启动程序，返回 stdout、stderr、退出码、超时和截断标记，不把命令输出视为新的指令。

## 文件工具的取舍

读取每次最多 200 行，单行最多展示 1500 字符；响应中的 nextLine 用于继续分页。只支持不超过 256 KiB 的 UTF-8 文本文件，超长行会标记 truncated。列举最多遍历 2000 个目录条目；文本搜索额外限制最多检查 250 个文件。结果量达到限制会标记 truncated。

write_file 只创建新文件，父目录应已存在，不会覆盖其他文件。edit_file 采用唯一原文本替换而非行号覆盖：多处匹配或未匹配时要求重新读取；审批后重新核对原内容，避免覆盖审批期间的用户修改。不提供删除、移动或批量替换接口。

受保护路径包括 .git、.env 系列（.env.example 除外）、常见密钥文件、node_modules 等。文件工具只提供防误操作边界，尚未实现通用 .gitignore、秘密探测或抗恶意并发路径替换机制。

## 命令权限与局限

不直接调用 shell、而是把程序和参数分别交给 spawn，减少 shell 字符串拼接导致的风险。但审批并不等于沙箱：程序本身可以访问当前系统账号可访问的资源，甚至启动其他程序。运行时间限制为 100 ms 到 30 s，默认 10 s；stdout、stderr 各最多保留 1000 字节。取消或超时会尝试终止直接子进程，不能保证终止其整个进程树。Windows 的 .cmd / .bat 可能无法直接启动，使用可执行程序或 node 入口；不要为了兼容而默认将所有命令交给 shell。

每次操作都需交互式授权，不提供全局自动批准开关。非交互式输入（包括从文件或管道传入 yes）不能授权。退出或取消不会回滚已经执行的副作用；会话的历史提交与实际文件修改是两个不同的边界。

## 验证清单

```bash
pnpm check
```

测试覆盖工作区文件列举、分页、搜索、路径越界、符号链接、硬链接、受保护路径、二进制及大文件；审批拒绝、唯一匹配、创建不覆盖、审批期间文件变化；命令参数、退出码、超时、输出上限、取消，以及 CLI 与 Mock 模型之间的调用循环。不依赖真实模型 API Key。

## 下一阶段

04 · Extensible Agent：在现有工具注册机制上设计 MCP 接入、按需加载 Skills、Hooks 和 AGENTS.md 指令发现，进一步明确来自外部工具或文件的指令与用户授权之间的边界。
