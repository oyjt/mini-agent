import type { WebState, WebTurn, ToolTrace } from '../../contracts.ts'
import type { PlanStep } from '../../../advanced/plan.ts'
import { el, icon, slot, formatDuration } from './dom.ts'

let markdownModule: Promise<typeof import('./markdown.ts')> | undefined
const lastMarkdown = new WeakMap<HTMLElement, string>()

/** 首次出现回复才加载 Markdown；旧流片段不能覆盖最新文本。 */
function renderMarkdown(target: HTMLElement, text: string) {
  if (lastMarkdown.get(target) === text) return
  lastMarkdown.set(target, text)
  // 模块加载前显示纯文本，不把模型文本直接放入 innerHTML。
  if (!markdownModule) target.textContent = text
  markdownModule ??= import('./markdown.ts')
  void markdownModule.then(module => {
    if (lastMarkdown.get(target) === text && target.isConnected) {
      // 仅 markdown-it（禁用 HTML、图片加载、危险链接）的输出可以进入这里。
      target.innerHTML = module.markdownToHtml(text)
    }
  }).catch(() => {
    if (lastMarkdown.get(target) === text) target.textContent = text
  })
}

function traceRow(tool: ToolTrace) {
  const row = el('div', 'grid grid-cols-[18px_minmax(0,1fr)_auto] items-center gap-2 border-t px-3 py-2.5 text-xs')
  const status = tool.status === 'success' ? icon('check', 'size-4 text-emerald-600') :
    tool.status === 'error' ? icon('close', 'size-4 text-destructive') : el('span', 'size-3.5 animate-spin rounded-full border-2 border-muted-foreground/35 border-t-muted-foreground')
  const details = el('div', 'min-w-0')
  details.append(el('span', 'block break-all font-medium', tool.name))
  if (tool.detail) details.append(el('span', 'block break-all text-muted-foreground', tool.detail))
  if (tool.code) details.append(el('span', 'text-destructive', tool.code))
  const info = el('div', 'text-right text-muted-foreground')
  info.append(el('span', '', tool.status === 'running' ? '运行中' : formatDuration(tool.durationMs)), el('span', 'block text-[10px]', '步骤 ' + tool.step))
  row.append(status, details, info)
  return row
}

/** 一个已提交轮次渲染一次；运行中只更新当前轮次的局部 DOM。 */
export class TurnView {
  readonly root = el('article', 'flex flex-col gap-7')
  private readonly user = el('div', 'max-w-[86%] whitespace-pre-wrap break-words rounded-[22px] rounded-br-sm bg-muted px-4 py-3 text-[15px] leading-7')
  private readonly label = el('span', 'text-xs font-normal text-muted-foreground')
  private readonly trace = el('details', 'tool-trace my-3 overflow-hidden rounded-xl border bg-background')
  private readonly traceHeading = el('span')
  private readonly traceStatus = el('span', 'grid size-4 shrink-0 place-items-center')
  private readonly traceRows = el('div')
  private readonly answer = el('div', 'message-markdown')
  private readonly copy = el('button', 'mt-2 inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted')
  private tools?: ToolTrace[]
  private copyText = ''

  constructor(turn: WebTurn, live: boolean, onCopy: (text: string) => void) {
    const userRow = el('div', 'flex justify-end')
    userRow.append(this.user)
    const agent = el('div', 'grid grid-cols-[32px_minmax(0,1fr)] items-start gap-3 max-sm:grid-cols-[27px_minmax(0,1fr)] max-sm:gap-2')
    const mark = el('span', 'mark size-8 text-base', 'm')
    const content = el('div', 'min-w-0')
    const head = el('div', 'mb-2 flex items-center gap-2 text-sm font-semibold')
    head.append('Mini Agent', this.label)
    const summary = el('summary', 'flex items-center gap-2.5 px-3 py-2.5 text-xs text-muted-foreground hover:bg-muted/50')
    summary.setAttribute('aria-label', '工具调用记录')
    summary.append(this.traceStatus, this.traceHeading, icon('right', 'chevron ml-auto size-4 transition-transform'))
    this.trace.append(summary, this.traceRows)
    this.trace.open = live
    this.copy.type = 'button'
    this.copy.title = '复制回答'
    this.copy.setAttribute('aria-label', '复制回答')
    this.copy.append(icon('copy', 'size-3.5'))
    this.copy.onclick = () => onCopy(this.copyText)
    content.append(head, this.trace, this.answer, this.copy)
    agent.append(mark, content)
    this.root.append(userRow, agent)
    this.update(turn, live)
  }

  update(turn: WebTurn, live: boolean, status = '') {
    this.user.textContent = turn.user
    this.label.textContent = live ? status || '正在生成' : status || (turn.durationMs === undefined ? '' : formatDuration(turn.durationMs))
    this.trace.hidden = !turn.tools.length && !turn.compacted
    const succeeded = turn.tools.filter(tool => tool.status === 'success').length
    const hasRunning = turn.tools.some(tool => tool.status === 'running')
    const hasError = turn.tools.some(tool => tool.status === 'error')
    this.traceStatus.replaceChildren(hasRunning ? el('span', 'size-3.5 animate-spin rounded-full border-2 border-muted-foreground/35 border-t-muted-foreground') : icon(hasError ? 'close' : 'check', hasError ? 'size-4 text-destructive' : 'size-4 text-emerald-600'))
    this.traceHeading.textContent = '已调用 ' + turn.tools.length + ' 个工具' +
      (succeeded !== turn.tools.length ? ' · ' + succeeded + ' 成功' : '') +
      (turn.durationMs === undefined ? '' : ' · ' + formatDuration(turn.durationMs)) +
      (turn.compacted ? ' · 上下文压缩' : '')
    if (this.tools !== turn.tools) {
      this.tools = turn.tools
      this.traceRows.replaceChildren(...turn.tools.map(traceRow))
    }
    if (turn.assistant) renderMarkdown(this.answer, turn.assistant)
    else this.answer.textContent = live ? '等待模型回复…' : '（本轮没有文本回复）'
    this.copyText = turn.assistant
    this.copy.hidden = live || !turn.assistant
  }
}

export function renderSidebar(root: HTMLElement, state: WebState, query: string, busy: boolean, dark: boolean) {
  const workspace = slot(root, '[data-workspace]')
  workspace.textContent = state.workspace?.split(/[/\\]/).filter(Boolean).at(-1) ?? '本地工作台'
  workspace.title = state.workspace ?? ''
  slot(root, '[data-mode]').textContent = state.mode
  slot(root, '[data-storage]').textContent = state.persistent ? '本地运行 · 会话已保存' : '本地运行 · 临时会话'
  const model = slot(root, '[data-model]')
  model.textContent = state.model || '未配置模型'
  model.title = state.model
  slot(root, '[data-theme-label]').textContent = dark ? '切换浅色模式' : '切换深色模式'
  root.querySelector('[data-theme-icon]')?.setAttribute('href', dark ? '#i-sun' : '#i-moon')
  const input = slot<HTMLInputElement>(root, '[data-search]')
  if (input.value !== query) input.value = query
  const nav = slot(root, '[data-sessions]')
  const today = new Date().toDateString()
  const sessions = state.sessions.filter(item => item.title.toLowerCase().includes(query.trim().toLowerCase()))
  const groups = [
    { label: '今天', items: sessions.filter(item => new Date(item.savedAt).toDateString() === today) },
    { label: '更早', items: sessions.filter(item => new Date(item.savedAt).toDateString() !== today) },
  ]
  nav.replaceChildren()
  for (const group of groups) {
    if (!group.items.length) continue
    const section = el('section', 'mb-5')
    section.append(el('h3', 'mb-1 px-2 text-xs font-medium text-muted-foreground', group.label))
    for (const session of group.items) {
      const button = el('button', 'flex w-full items-center gap-2 rounded-lg px-2.5 py-2.5 text-left text-sm hover:bg-sidebar-accent ' +
        (session.id === state.sessionId ? 'bg-sidebar-accent font-medium' : 'text-muted-foreground'))
      button.type = 'button'
      button.title = session.title
      button.disabled = busy
      button.dataset.session = session.id
      button.setAttribute('aria-current', session.id === state.sessionId ? 'true' : 'false')
      button.append(icon('chat', 'size-4'), el('span', 'truncate', session.title))
      section.append(button)
    }
    nav.append(section)
  }
  if (!sessions.length) nav.append(el('p', 'px-2 py-3 text-xs text-muted-foreground', query ? '未找到会话' : '暂无会话'))
}

export function renderPlan(root: HTMLElement, plan: PlanStep[], latest?: WebTurn) {
  slot(root, '[data-plan-empty]').hidden = plan.length > 0
  slot(root, '[data-plan-content]').hidden = plan.length === 0
  const completed = plan.filter(step => step.status === 'completed').length
  slot(root, '[data-plan-status]').textContent = completed === plan.length ? '全部完成' : '进行中'
  slot(root, '[data-plan-count]').textContent = completed + ' / ' + plan.length
  const progress = slot<HTMLProgressElement>(root, '[data-progress]')
  progress.max = Math.max(1, plan.length)
  progress.value = completed
  const steps = slot(root, '[data-steps]')
  steps.replaceChildren(...plan.map(step => {
    const li = el('li', 'flex items-start gap-2.5')
    const mark = el('span', 'grid size-6 shrink-0 place-items-center rounded-full ' +
      (step.status === 'completed' ? 'bg-emerald-600/10 text-emerald-600' : 'bg-muted text-muted-foreground'))
    mark.append(icon(step.status === 'completed' ? 'check' : 'circle', 'size-3.5'))
    const detail = el('div')
    detail.append(el('p', 'break-words text-sm font-medium leading-6', step.title),
      el('p', 'text-xs text-muted-foreground', { pending: '待开始', in_progress: '进行中', completed: '已完成' }[step.status]))
    li.append(mark, detail)
    return li
  }))
  slot(root, '[data-run-info]').hidden = !latest
  const metrics = slot(root, '[data-metrics]')
  const values = [['工具调用', latest ? latest.tools.length + ' 次' : '—'], ['耗时', formatDuration(latest?.durationMs)]]
  if (latest?.tokens !== undefined) values.push(['Token', latest.tokens.toLocaleString()])
  metrics.replaceChildren(...values.map(([name, value]) => {
    const metric = el('div', 'rounded-xl border p-3')
    metric.append(el('small', 'block text-xs text-muted-foreground', name), el('strong', 'mt-1 block text-sm tabular-nums', value))
    return metric
  }))
  const compaction = slot(root, '[data-compaction]')
  compaction.hidden = !latest?.compacted
  compaction.textContent = latest?.compacted ? '本轮压缩了 ' + latest.compacted + ' 条历史消息' : ''
}
