import { lstat, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { Ajv } from 'ajv'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { z } from 'zod'
import { requireApproval, type Approve } from '../tools/coding/permission.ts'
import { ToolError } from '../tools/errors.ts'
import type { RegisteredTool, ToolRegistry } from '../tools/registry.ts'

const configSchema = z.strictObject({
  mcpServers: z.record(z.string().regex(/^[a-zA-Z0-9-]{1,24}$/), z.strictObject({
    command: z.string().min(1).max(200).refine(value => !value.includes('\0')),
    args: z.array(z.string().max(1000).refine(value => !value.includes('\0'))).max(30).default([]),
  })),
})
export type McpConfig = z.output<typeof configSchema>

export async function readMcpConfig(path: string): Promise<McpConfig> {
  const file = resolve(path)
  const info = await lstat(file).catch(() => { throw new Error('无法读取 MCP 配置文件') })
  if (!info.isFile() || info.size > 32768) throw new Error('MCP 配置必须是小于 32 KiB 的普通 JSON 文件')
  let raw: unknown
  try { raw = JSON.parse(await readFile(file, 'utf8')) } catch { throw new Error('MCP 配置不是有效 JSON') }
  const parsed = configSchema.safeParse(raw)
  if (!parsed.success || Object.keys(parsed.data.mcpServers).length > 5) throw new Error('MCP 配置格式无效（最多 5 个 stdio 服务）')
  return parsed.data
}

const timeout = 10000

/**
 * MCP Client 负责连接生命周期；模型只看到统一注册的工具。
 * 仅支持用户显式指定的本地 stdio 服务，不自动执行仓库中的配置。
 */
export class McpManager {
  private readonly clients: Client[] = []
  private readonly ajv7 = new Ajv({ strict: true, strictTypes: false })
  private readonly ajv20 = new Ajv2020({ strict: true, strictTypes: false })

  async connect(config: McpConfig, registry: ToolRegistry, cwd: string, approve?: Approve, signal?: AbortSignal): Promise<void> {
    const tools: RegisteredTool[] = []
    try {
      for (const [server, spec] of Object.entries(config.mcpServers)) {
        // 启动本地程序本身就是有副作用的动作，先审批，再建立连接。
        await requireApproval(approve, { kind: 'mcp-start', server, cwd, command: spec.command, args: spec.args }, signal)
        const client = new Client({ name: 'mini-agent', version: '0.4.0' }, { capabilities: {} })
        const transport = new StdioClientTransport({
          command: spec.command, args: spec.args, cwd, stderr: 'ignore', maxBufferSize: 256 * 1024,
        })
        this.clients.push(client)
        try { await client.connect(transport, { timeout, signal }) }
        catch { await transport.close().catch(() => {}); signal?.throwIfAborted(); throw new Error('MCP 连接失败：' + server) }
        let cursor: string | undefined
        let pages = 0
        do {
          signal?.throwIfAborted()
          const page = await client.listTools(cursor ? { cursor } : undefined, { timeout, signal }).catch(() => {
            signal?.throwIfAborted()
            throw new Error('MCP 工具发现失败：' + server)
          })
          for (const tool of page.tools) {
            const name = 'mcp_' + server + '_' + tool.name
            if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name)) throw new Error('MCP 工具名称无效或过长：' + server)
            if (tools.length >= 50) throw new Error('MCP 工具数量超过上限（50）')
            if (JSON.stringify(tool.inputSchema).length > 12000) throw new Error('MCP 工具 Schema 过大：' + name)
            // MCP 原生提供 JSON Schema；严格校验，不解析远程引用或静默跳过未知关键字。
            const compiler = tool.inputSchema.$schema === 'http://json-schema.org/draft-07/schema#' ? this.ajv7 : this.ajv20
            let validate
            try { validate = compiler.compile(tool.inputSchema) }
            catch { throw new Error('MCP 工具输入 Schema 不受支持：' + name) }
            if ('$async' in validate && validate.$async) throw new Error('不支持异步 MCP Schema：' + name)
            tools.push({
              definition: { name, description: '外部 MCP 工具（' + server + '）：' + (tool.description ?? tool.name).slice(0, 1000), inputSchema: tool.inputSchema },
              validate(input) {
                return input !== null && typeof input === 'object' && !Array.isArray(input) && validate(input) === true
                  ? { success: true, data: input } : { success: false }
              },
              async execute(input, context) {
                const args = input as Record<string, unknown>
                // 即使服务声称工具只读，也不信任远端注解来自动批准。
                await requireApproval(approve, { kind: 'mcp-call', server, tool: tool.name, arguments: args }, context.signal)
                const result = await client.callTool({ name: tool.name, arguments: args }, undefined, { timeout, signal: context.signal })
                if (result.isError) throw new ToolError('EXECUTION_FAILED', 'MCP 工具返回错误')
                const content = result.content
                if (!Array.isArray(content)) throw new ToolError('EXECUTION_FAILED', '不支持的 MCP 工具响应')
                // 当前模型协议只支持文本工具结果；不回填图片、音频或资源对象。
                return { content: content.filter(item => item.type === 'text').map(item => item.text), structuredContent: result.structuredContent, omitted: content.filter(item => item.type !== 'text').length }
              },
            })
          }
          cursor = page.nextCursor
          if (++pages >= 10 && cursor) throw new Error('MCP 工具列表分页超过上限：' + server)
        } while (cursor)
      }
      // 所有连接和 Schema 都成功后才注册，失败时不留下部分可用工具。
      const names = new Set(registry.getDefinitions().map(tool => tool.name))
      for (const tool of tools) {
        if (names.has(tool.definition.name)) throw new Error('MCP 工具名称冲突：' + tool.definition.name)
        names.add(tool.definition.name)
      }
      for (const tool of tools) registry.register(tool)
    } catch (error) {
      await this.close()
      throw error
    }
  }

  async close(): Promise<void> {
    await Promise.allSettled(this.clients.splice(0).map(client => client.close()))
  }
}
