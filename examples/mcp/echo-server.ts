import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'

// 教程使用无副作用的本地 MCP Server；stdout 仅由协议使用。
const server = new McpServer({ name: 'mini-agent-echo', version: '1.0.0' })
server.registerTool('echo', {
  description: '原样返回输入的文本。',
  inputSchema: { text: z.string().min(1).max(1000) },
}, async ({ text }) => ({ content: [{ type: 'text', text }] }))
await server.connect(new StdioServerTransport())
