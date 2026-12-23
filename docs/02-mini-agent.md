# 02 · Mini Agent

学习目标：理解 Function Calling 只是模型的结构化行动建议；真正控制执行的是 Agent Runtime。

## 核心模块

| 模块 | 职责 |
| --- | --- |
| ModelProvider | 接收工具 JSON Schema，输出统一的工具调用 |
| ToolRegistry | 管理允许执行的工具白名单 |
| ToolExecutor | 解析 JSON、Zod 校验、执行与结构化错误 |
| AgentLoop | 管理模型调用、顺序执行工具、回填结果与终止条件 |
| ChatSession | 在成功结束时提交完整的会话消息链 |

```mermaid
sequenceDiagram
    participant U as 用户
    participant A as AgentLoop
    participant M as ModelProvider
    participant T as ToolExecutor
    U->>A: 计算 27 × 34
    A->>M: 消息 + 工具 Schema
    M-->>A: tool_calls（calculator）
    A->>T: 解析、校验、执行
    T-->>A: {"ok":true,"value":{"result":918}}
    A->>M: assistant 工具调用 + 对应 tool 结果
    M-->>A: 最终文本 + stop
    A-->>U: 918
```

OpenAI 的 tool_calls 可能在 SSE 多个帧分片传输。传输层以 index 累积 ID、名称、参数，直到明确结束后发送完整调用。AgentLoop 保留 assistant 调用消息，并为每个 tool_call_id 写入一个 tool 消息；这些消息组成下一次请求。多工具顺序执行，避免并发和关联 ID 带来的额外复杂度。

## 安全边界

模型只允许请求已注册的内置工具。执行器收到不存在工具、无效 JSON 或不满足 Schema 的参数时返回结构化失败，不执行工具。计算器只接受有限数值与固定运算，不调用 eval。超过步骤或工具次数限制停止；取消或途中失败不会把截断的消息链提交到会话。工具输入与结果各限制 16,384 个字符，流片段和 ID 有界。

本阶段只运行无外部副作用的工具，尚未实现通用权限询问、文件沙箱、命令执行或独立工具超时。不要将未经信任的工具直接注册到当前运行时。

## 学习实验

1. 使用 pnpm chat 计算一个复杂算式，观察模型调用工具的日志。
2. 使用 pnpm chat --chat-only 对比不带工具的文本对话。
3. 修改 --max-steps 为 1，观察模型提出工具调用后的终止条件。
4. 执行 pnpm test，查看 Mock 模型如何构造分片、多工具调用、无效参数和中断场景。

下一阶段：受工作区约束的文件工具与命令运行。必须先实现路径边界和权限策略，再开放外部副作用。
