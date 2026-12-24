import MarkdownIt from 'markdown-it'

/** Markdown 只能生成解析器的安全标签：禁用 HTML、远程图片和危险链接。 */
const md = new MarkdownIt({ html: false, linkify: false, typographer: false, breaks: true })
const escape = md.utils.escapeHtml
md.renderer.rules.image = (tokens, index) => '[图片：' + escape(tokens[index]?.content ?? '未展示') + ']'
md.renderer.rules.link_open = (tokens, index, options, _env, renderer) => {
  const token = tokens[index]!
  token.attrSet('target', '_blank')
  token.attrSet('rel', 'noopener noreferrer')
  return renderer.renderToken(tokens, index, options)
}
md.renderer.rules.fence = (tokens, index) => {
  const token = tokens[index]!
  const info = token.info.trim().split(/\s+/)[0] ?? ''
  const label = /^[a-zA-Z0-9_+.-]{1,40}$/.test(info) ? info : '代码'
  return '<div class="code-box"><div class="code-header"><span>' + escape(label) +
    '</span><button type="button" data-copy-code class="rounded-md px-2 py-1 hover:bg-accent" aria-label="复制代码">复制</button></div><pre><code>' +
    escape(token.content) + '</code></pre></div>\n'
}

export function markdownToHtml(content: string): string {
  return md.render(content)
}
