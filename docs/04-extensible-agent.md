# 04 · Extensible Agent

## 本阶段目标

建立一套可扩展又不失控制的 Agent Harness：使用 MCP 接入外部工具、使用 Skills 组织可复用的工作方法、通过 Hooks 插入运行时逻辑，以及自动加载当前项目中的协作规范。不引入上层 Agent 框架。

```mermaid
flowchart LR
  CLI --> Project[AGENTS.md 与 Skill 索引]
  Project --> Session[ChatSession]
  CLI --> MCP[MCP Client]
  MCP --> Registry[ToolRegistry]
  Session --> Loop[AgentLoop]
  Loop --> Executor[ToolExecutor]
  Executor --> Before[前置 Hook]
  Before --> Permission[工具权限检查]
  Permission --> Registry
  Registry --> After[后置 Hook]
  After --> Loop
```

核心原则是扩展仍然走同一个工具注册、参数校验、执行和结果回填链路；MCP 不绕开现有的权限检查，外部文件也不是可信的运行时脚本。

## MCP

MCP（Model Context Protocol）为客户端发现和调用服务端工具提供统一协议。项目使用官方 TypeScript SDK v1 的 Client 与 StdioClientTransport，不手写传输、握手、JSON-RPC 和取消逻辑。输入 Schema 使用 Ajv 校验（支持默认 JSON Schema 2020-12 及显式 draft-07，在不支持、异步或远程引用的 Schema 上失败）。

配置文件是明确指定的 JSON，例如仓库自带的 mcp.example.json：

```json
{
  "mcpServers": {
    "demo": {
      "command": "node",
      "args": ["examples/mcp/echo-server.ts"]
    }
  }
}
```

```bash
pnpm code --mcp-config mcp.example.json
```

启动服务前检查命令与工作目录，输入 yes。然后请模型调用 mcp_demo_echo 回显一段文字，再检查具体参数并确认。示例服务在 examples/mcp/echo-server.ts，本地执行且不接触真实凭据。也可使用 `pnpm chat --mcp-config mcp.example.json` 仅启用内置工具与 MCP。

McpManager 的职责：

1. 解析并校验配置，连接用户批准的 stdio 服务。
2. 初始化并通过 tools/list 分页发现工具；将远端名称加上服务标识，防止不同服务之间的命名冲突。
3. 编译输入 Schema 后统一注册；模型发出 tools/call 时先校验参数，再逐次请求审批。
4. 回填文本内容和结构化内容，记录非文本内容省略数量；MCP isError 响应以工具失败报告。
5. 退出或启动失败时关闭已连接的客户端。

限制：最多 5 个服务、50 个工具、每个服务最多 10 页；单次协议请求超时 10 秒，stdio 响应缓冲 256 KiB。工具结果还有运行时 16 KiB（按序列化字符数计算）的上限。MCP 服务本身拥有当前系统用户的权限；启动和调用审批不是沙箱，也不能保证恶意服务不会在初始化时产生副作用。仅连接自己信任的程序。SDK 使用默认安全环境变量子集，不支持从配置注入任意环境变量；不传递模型 API Key。相对参数由工作区根目录（普通 Chat 为当前目录）解析。当前只支持启动时的工具列表，不跟踪动态列表变化，不支持 HTTP、OAuth、资源、提示模板、采样或自动安装。服务的只读注解只是提示，不自动授予权限。对包含复杂 JSON Schema 的服务也必须建立信任，校验器本身并非隔离环境。

参考：[官方 TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)。

## Skills：逐层披露

目录约定：

```text
.mini-agent/skills/
  code-review/
    SKILL.md
```

```markdown
---
name: code-review
description: 检查代码变更的正确性、边界条件、权限及测试覆盖率。
---

# 代码审查

1. 阅读相关实现与测试。
2. 根据影响描述具体问题与修复建议。
```

- 启动时校验 YAML front matter（name 必须与文件夹一致，description 非空），只向模型发送名称、描述和路径。当前目录最多扫描 100 个条目，最多发现 30 个 Skill。
- 模型需要使用技能时，通过 load_skill({ name: "code-review" }) 加载完整正文；未知名称、非法路径或过长内容会失败。
- 可在 Skill 目录放参考文档，并通过已有 read_file 按需读取。附带脚本不会自动运行。仓库示例仅包含 Markdown。
- 本阶段只支持工作区的 .mini-agent/skills，暂不跨目录发现、不安装远程 Skill、不执行插件。项目上下文启动时固定，索引修改后需重启。

参考：[Agent Skills 规范](https://agentskills.io/specification)。本阶段只实现教学所需的元数据与按需加载子集。

## Hooks：介入工具生命周期

Hook 使用程序化 TypeScript 接口，不加载来自项目的任意 JS、TS 或 shell Hook：

```ts
import { AgentLoop } from '../src/core/loop.ts'

const loop = new AgentLoop(provider, {
  registry,
  hooks: {
    beforeToolCall({ name }) {
      // 可明确返回 false 拒绝调用。
      return name !== 'run_command'
    },
    afterToolCall({ name, result, durationMs }) {
      console.log(name, result.ok, durationMs)
    },
  },
})
```

beforeToolCall 在名称查找、JSON 解析和 Schema 校验完成后运行；拒绝或抛错均默认阻止该调用。afterToolCall 观察执行结果、拒绝结果与耗时，可用于审计或统计；抛错不覆盖已执行工具的结果。Hooks 得到快照，不能修改实际参数、伪造执行结果或者放行未经批准的操作。取消时不保证调用后置 Hook。本阶段不实现任意配置脚本、会话级 Hook 或 Hook 沙箱。

`pnpm code --trace` 使用内置示例 Hook 输出工具名称、耗时和状态，不记录参数或完整结果。

## AGENTS.md

Coding 模式自动读取工作区根目录的 AGENTS.md（最多 8000 字符）及 Skill 索引，将其作为首轮用户消息中的项目参考资料，清空会话后重新注入。它不成为 system 消息；高优先级的运行规则与真实用户任务保留自己的边界。当前只读取根目录，不递归或合并子目录规则。针对不可信工作区，使用 --no-project-context 禁用两项自动发现；不限制用户明确要求的普通文件读取。

模型虽然能参考项目中的文档，但不能从文件内容自行批准写入、命令或 MCP 调用。项目内容可能被传输至配置的模型供应商，使用前确认允许。

## 验证

```bash
pnpm check
pnpm code --mcp-config mcp.example.json --trace
```

新增测试覆盖 AGENTS.md 上下文层级、会话重置、Skill 元数据与路径限制、按需读取、Hook 顺序与拒绝策略，以及真实本地 MCP stdio 服务的发现、输入校验、逐次审批和结果回填。没有真实模型 API Key 或远程服务依赖。

## 下一阶段

05 · Advanced Agent：上下文窗口管理与压缩、任务规划、Subagent 和更细粒度的权限策略。
