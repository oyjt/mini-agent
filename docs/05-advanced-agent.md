# 05 · Advanced Agent

## 本阶段目标

让 Agent 能够在较长任务中管理上下文、记录任务计划、委派独立的只读任务，并通过可配置策略缩小工具权限。保持 TypeScript 原生 Runtime，不引入高级 Agent 框架。

```mermaid
flowchart TD
  User[用户任务] --> Session[ChatSession]
  Session --> Budget{上下文字符预算}
  Budget -->|需要压缩| Summary[模型生成早期历史摘要]
  Budget -->|无需压缩| Loop[AgentLoop]
  Summary --> Loop
  Loop --> Executor[ToolExecutor：参数校验]
  Executor --> Policy[权限策略与 Hooks]
  Policy --> Plan[计划状态]
  Policy --> Child[只读 Subagent]
  Policy --> Existing[文件、命令、MCP 工具]
  Existing --> Approval[工具自身审批]
  Child --> ChildLoop[独立 Agent Loop + 只读工具与同一策略]
  Plan --> Result[工具结果]
  ChildLoop --> Result
  Approval --> Result
  Result --> Loop
```

## 1. 上下文预算与压缩

```bash
pnpm advanced --context-chars 48000
```

本阶段使用 JSON 序列化后的消息字符数作为预算估算（默认 48000，范围 4000–1000000），不是模型供应商的精确 Token 计数。工具 Schema、协议额外字段以及模型内部推理 Token 不计入此预算。长项目指令或工具结果需要更大的预算。

每轮开始时：

1. 保留原始 system 消息和当前用户任务，不静默截断它们。
2. 达到预算的 75% 时，按完整用户轮次拆分历史，优先保留最近最多 2 个完整轮次；所有 assistant tool_calls 及对应 tool 结果保存在同一轮次。
3. 使用相同 ModelProvider 但不注册任何工具，生成更短的旧历史摘要，保留用户目标、决策、已验证结果、权限拒绝及待办。为控制摘要请求大小，超长历史数据取首尾并标记省略，摘要最多 1800 字符或预算的 12%。
4. 摘要作为低优先级 user 参考消息，重新附加项目上下文，不成为 system 指令；成功压缩后发出 context-compacted 事件。新一轮成功完成后才提交压缩后的历史，失败或取消不丢弃原历史。
5. 每次模型调用也检查消息预算；如果同一轮工具结果太大，终止该轮并提示缩小任务或提高预算。当前不在未完成工具链中间压缩。

摘要可能遗漏内容或不准确，不是原始记录。若摘要无效、超限且不能缩减，则报告错误并保留原历史。执行过的文件或命令副作用不会因会话失败而回滚。额外摘要请求可能产生费用，真实模型上下文大小仍以供应商限制为准。

## 2. Planning：任务计划

两个工具：

- update_plan：创建或更新完整步骤列表。1–8 步，每步包含稳定 ID、标题和状态，ID 必须唯一，最多一项进行中。
- get_plan：获取当前计划快照。

状态使用 pending、in_progress、completed。CLI 将计划更新打印在 stderr，模型根据实际结果自主更新；计划本身不会执行工具，也不证明步骤成功。状态驻留内存，可跨对话轮次使用，CLI 的 /clear 同时清空计划。失败轮次的计划更新不会自动回滚。

```bash
pnpm advanced "先制定计划，再解释本项目的 Agent Loop 和权限边界"
```

## 3. Subagent：独立只读子任务

delegate_task 支持两种角色 explore（代码探索）和 review（代码审查）。父 Agent 将明确的小任务描述传给新的 ChatSession，子 Agent 使用相同模型服务，但拥有独立的会话、工具注册表和最多 4 个模型步骤、5 次工具调用、48000 字符预算。每轮 CLI 最多调用两个子 Agent。返回最终结论（最多 2000 字符及截断标记），不把其内部完整消息链塞入主会话。主 Agent 需要独立验证子 Agent 的结论。

子 Agent 的工具白名单仅包含 calculator、current_time、list_files、read_file、search_files、load_skill。它不会获得主会话完整历史、写入、命令、MCP、计划或继续委派工具，也继承父会话的权限策略和 Hook。父会话取消时，取消信号传播到子会话。当前串行执行，不是线程或操作系统沙箱；只读工作区与模型输出仍是参考数据。子 Agent 自身可以发起额外模型请求，使用 --usage 可累计父模型、摘要及成功子任务返回的用量；未返回计费数据或失败子任务的用量无法精确统计。

## 4. 细粒度权限策略

使用明确指定的本地 JSON 文件，而非自动执行仓库自带的规则或允许模型修改运行时策略：

```bash
pnpm advanced --permissions permissions.example.json
```

示例配置：

```json
{
  "default": "deny",
  "allow": ["read_*", "search_files", "list_files", "update_plan", "get_plan", "delegate_task"],
  "ask": ["edit_file", "run_command:git"],
  "deny": ["mcp_*", "run_command:rm"]
}
```

- 规则匹配工具名称（精确或末尾 * 前缀匹配），也支持 run_command:程序名 的精确匹配。不使用任意正则或路径通配，命令参数、文件路径仍由工具原有校验及具体审批处理。
- 规则优先级：deny > ask > allow > default。未指定 default 时为 allow，仅表示可以进入工具自己的执行检查。
- allow 不绕过 write_file、edit_file、run_command 或 MCP 工具的逐次审批。ask 对本来不需审批的工具增加一次确认，对已有强制审批的工具不重复问。deny 在执行前阻止工具。
- 这是一层运行时工具级策略，不是命令行沙箱，也不是文件路径级访问控制；允许某个程序进入审批不代表它的参数或行为安全。MCP 服务启动仍由显式配置与独立审批控制。
- 权限策略通过 ToolHooks 接入现有执行器；与 --trace 组合使用。任意前置 Hook 拒绝后，后续 Hook 不可能重新放行。无交互模式时 ask 默认拒绝。

`permissions.example.json` 中允许读取、计划和委派，文件变更及 git 命令需要批准，其他命令和 MCP 工具默认拒绝。可复制为 permissions.local.json 自行调整，无需提交本地配置。

## 5. 验证

```bash
pnpm check
pnpm advanced --permissions permissions.example.json --trace
```

测试覆盖早期历史压缩、完整工具链保留、失败时原历史不变、摘要不带工具、计划校验及重置、子 Agent 隔离与次数限制、继承权限策略、拒绝优先、二次审批不绕过、非交互拒绝；使用 Mock 模型，避免真实 API 调用。

## 下一阶段

06 · Production Agent：会话持久化、恢复、沙箱边界、评估、CLI 与 Web UI。
