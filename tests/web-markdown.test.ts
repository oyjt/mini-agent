import { describe, expect, it } from 'vitest'
import { markdownToHtml } from '../src/web/client/src/markdown.ts'

describe('轻量 Web Markdown', () => {
  it('渲染标题、表格和可复制代码块', () => {
    const html = markdownToHtml('# 标题\n\n| A | B |\n|---|---|\n|1|2|\n\n```ts\nconst x = "<tag>"\n```')
    expect(html).toContain('<h1>标题</h1>')
    expect(html).toContain('<table>')
    expect(html).toContain('data-copy-code')
    expect(html).toContain('&lt;tag&gt;')
    expect(html).toContain('>ts</span>')
  })

  it('禁用模型原始 HTML、危险链接和远程图片请求', () => {
    const html = markdownToHtml('<script>alert(1)</script>\n\n<img src="https://example.com/x" onerror="alert(1)">\n\n[坏链接](javascript:alert(1))\n\n![外部图片](https://example.com/private.png)\n\n[安全链接](https://example.com)')
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('href="javascript:')
    expect(html).not.toContain('src="https://')
    expect(html).toContain('[图片：外部图片]')
    expect(html).toContain('target="_blank"')
    expect(html).toContain('rel="noopener noreferrer"')
  })

  it('代码语言名和代码内容不可注入 HTML', () => {
    const html = markdownToHtml('```"><img\n</code><svg onload=alert(1)>\n```')
    expect(html).not.toContain('<svg')
    expect(html).not.toContain('<img')
    expect(html).toContain('&lt;svg')
    expect(html).toContain('>代码</span>')
  })
})
