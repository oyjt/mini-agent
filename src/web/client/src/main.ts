import './index.css'
import type { WebState, WebTurn, WebEvent, ToolTrace } from '../../contracts.ts'
import { required, cloneTemplate, slot } from './dom.ts'
import { fetchState, sessionAction, streamChat } from './api.ts'
import { TurnView, renderSidebar, renderPlan } from './view.ts'

const desktopSidebar = required('desktop-sidebar')
const mobileSidebar = required<HTMLDialogElement>('mobile-sidebar')
const mobileSidebarContent = required('mobile-sidebar-content')
const desktopPlan = required('desktop-plan')
const mobilePlan = required<HTMLDialogElement>('mobile-plan')
const mobilePlanContent = required('mobile-plan-content')
const sessionDialog = required<HTMLDialogElement>('session-dialog')
const menu = required<HTMLDetailsElement>('session-menu')
const prompt = required<HTMLTextAreaElement>('prompt')
const scroller = required('scroll')
const turnsContainer = required('turns')
const draftContainer = required('draft')
const titleInput = required<HTMLInputElement>('session-title-input')
const confirm = required<HTMLButtonElement>('dialog-confirm')

cloneTemplate('sidebar-template', desktopSidebar)
cloneTemplate('sidebar-template', mobileSidebarContent)
cloneTemplate('plan-template', desktopPlan)
cloneTemplate('plan-template', mobilePlanContent)
const sidebars = [desktopSidebar, mobileSidebarContent]
const plans = [desktopPlan, mobilePlanContent]
const narrowSidebar = matchMedia('(max-width: 767px)')
const narrowPlan = matchMedia('(max-width: 899px)')

let state: WebState = { model: '', mode: '本地对话', sessions: [], turns: [], plan: [], busy: false, persistent: false }
let draft: WebTurn | undefined
let draftView: TurnView | undefined
let controller: AbortController | undefined
let loading = true
let acting = false
let running = false
let query = ''
let atBottom = true
let status = ''
let error = ''
let dialogAction: 'rename' | 'delete' = 'rename'
let frame = 0
let pollTimer: ReturnType<typeof setTimeout> | undefined
let toastTimer: ReturnType<typeof setTimeout> | undefined
let dark = matchMedia('(prefers-color-scheme: dark)').matches
try {
  const saved = localStorage.getItem('mini-agent-theme')
  if (saved === 'dark' || saved === 'light') dark = saved === 'dark'
} catch { /* 本地存储不可用时仍支持主题切换 */ }

const busy = () => loading || acting || running || state.busy
const currentTitle = () => state.sessions.find(item => item.id === state.sessionId)?.title ?? '新对话'

function notify(text: string) {
  clearTimeout(toastTimer)
  const toast = required('toast')
  toast.textContent = text
  toast.hidden = false
  toastTimer = setTimeout(() => { toast.hidden = true }, 1800)
}

async function copy(text: string) {
  try { await navigator.clipboard.writeText(text); notify('已复制') }
  catch { notify('复制失败，请手动选择文本') }
}

function showStatus(text: string, failure = '') {
  status = text
  error = failure
  const statusNode = required('status')
  statusNode.textContent = text
  statusNode.hidden = !text
  const errorNode = required('error')
  errorNode.textContent = failure
  errorNode.hidden = !failure
}

function updateControls() {
  const blocked = busy()
  required<HTMLButtonElement>('send').disabled = blocked || !prompt.value.trim()
  required('send').hidden = running
  required('stop').hidden = !running
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-session-action], [data-session], [data-prompt]')) button.disabled = blocked
  menu.setAttribute('aria-disabled', String(blocked))
  confirm.disabled = blocked || (dialogAction === 'rename' && !titleInput.value.trim())
}

function renderSidebars() {
  for (const sidebar of sidebars) renderSidebar(sidebar, state, query, busy(), dark)
  required('header-model').textContent = state.model || '未配置模型'
  required('header-model').title = state.model
  updateControls()
}

function syncPlanButton() {
  const expanded = narrowPlan.matches ? mobilePlan.open : !desktopPlan.hidden
  required('plan-toggle').setAttribute('aria-expanded', String(expanded))
  required('plan-toggle').classList.toggle('bg-muted', expanded)
}

function displayPlan(open: boolean) {
  if (narrowPlan.matches) {
    if (open && !mobilePlan.open) mobilePlan.showModal()
    if (!open && mobilePlan.open) mobilePlan.close()
  } else { desktopPlan.hidden = !open }
  syncPlanButton()
}
function showSidebar(open: boolean) {
  if (narrowSidebar.matches) {
    if (open && !mobileSidebar.open) mobileSidebar.showModal()
    if (!open && mobileSidebar.open) mobileSidebar.close()
  } else {
    desktopSidebar.hidden = !open
    required('desktop-open').hidden = open
  }
}

function updatePlan() {
  const latest = draft ?? state.turns.at(-1)
  for (const root of plans) renderPlan(root, state.plan, latest)
  const completed = state.plan.filter(step => step.status === 'completed').length
  required('plan-count').textContent = state.plan.length ? completed + '/' + state.plan.length : ''
}

function goBottom() {
  atBottom = true
  scroller.scrollTop = scroller.scrollHeight
  required('jump-wrap').hidden = true
}
function afterRender() {
  if (atBottom) requestAnimationFrame(() => { if (atBottom) goBottom() })
}

function renderHistory() {
  required('conversation-title').textContent = currentTitle()
  turnsContainer.replaceChildren(...state.turns.map(turn => new TurnView(turn, false, text => void copy(text)).root))
  required('empty').hidden = Boolean(state.turns.length || draft)
  required('conversation').hidden = !state.turns.length && !draft
  required('empty-title').textContent = loading ? '正在加载工作台…' : '今天想完成什么？'
  afterRender()
}

function renderDraft() {
  frame = 0
  if (!draft) {
    draftContainer.replaceChildren()
    draftView = undefined
  } else if (!draftView) {
    draftView = new TurnView(draft, running, text => void copy(text))
    draftContainer.replaceChildren(draftView.root)
    draftView.update(draft, running, status)
  } else draftView.update(draft, running, status)
  required('empty').hidden = Boolean(state.turns.length || draft)
  required('conversation').hidden = !state.turns.length && !draft
  updatePlan()
  afterRender()
}
function queueDraft() {
  if (!frame) frame = requestAnimationFrame(renderDraft)
}

function applyState(next: WebState) {
  const changed = next.sessionId !== state.sessionId
  state = next
  if (changed) {
    draft = undefined
    draftView = undefined
    draftContainer.replaceChildren()
    atBottom = true
    desktopPlan.hidden = narrowPlan.matches || !state.plan.length
    if (mobilePlan.open) mobilePlan.close()
  } else if (draft && !running) {
    // 连接结束前服务端可能已经提交成功，重新读取后不重复展示这一轮。
    const latest = state.turns.at(-1)
    if (latest && latest.user === draft.user && Date.parse(latest.createdAt) >= Date.parse(draft.createdAt)) {
      draft = undefined
      draftView = undefined
      draftContainer.replaceChildren()
    }
  }
  renderHistory()
  renderSidebars()
  updatePlan()
  syncPlanButton()
  schedulePoll()
}

function schedulePoll() {
  clearTimeout(pollTimer)
  if (state.busy && !running && !acting) pollTimer = setTimeout(() => void refresh(), 700)
}
async function refresh() {
  try { applyState(await fetchState()); return true }
  catch (cause) {
    if (!running) showStatus(status, cause instanceof Error ? cause.message : '无法加载会话')
    schedulePoll()
    return false
  }
}

async function action(path: string, body: Record<string, unknown>) {
  if (busy() || !state.sessionId) return false
  acting = true
  showStatus('')
  updateControls()
  try {
    const next = await sessionAction(path, body)
    draft = undefined
    draftView = undefined
    draftContainer.replaceChildren()
    applyState(next)
    return true
  } catch (cause) {
    showStatus('', cause instanceof Error ? cause.message : '会话操作失败')
    await refresh()
    return false
  } finally {
    acting = false
    updateControls()
    schedulePoll()
  }
}

function upsertTool(tools: ToolTrace[], tool: ToolTrace) {
  return tools.some(item => item.id === tool.id)
    ? tools.map(item => item.id === tool.id ? tool : item)
    : [...tools, tool]
}

async function send(message: string) {
  const id = state.sessionId
  if (!id || busy() || !message.trim()) return
  const ac = new AbortController()
  controller = ac
  running = true
  atBottom = true
  showStatus('正在思考…')
  draft = { id: crypto.randomUUID(), user: message.trim(), assistant: '', createdAt: new Date().toISOString(), tools: [] }
  draftView = undefined
  draftContainer.replaceChildren()
  prompt.value = ''
  resizePrompt()
  renderDraft()
  updateControls()
  let done = false

  const onEvent = (event: WebEvent) => {
    if (!draft && event.type !== 'done') return
    switch (event.type) {
      case 'text-delta':
        draft!.assistant += event.text
        showStatus('正在生成…')
        break
      case 'tool-start':
      case 'tool-result':
        draft!.tools = upsertTool(draft!.tools, event.tool)
        showStatus(event.type === 'tool-start' ? '正在调用 ' + event.tool.name : event.tool.status === 'success' ? '工具已完成' : '工具执行失败')
        break
      case 'plan': {
        const hadPlan = state.plan.length > 0
        state.plan = event.plan
        if (!hadPlan && state.plan.length && !narrowPlan.matches) displayPlan(true)
        break
      }
      case 'context-compacted':
        draft!.compacted = (draft!.compacted ?? 0) + event.removedMessages
        showStatus('已压缩较早历史')
        break
      case 'usage':
        draft!.tokens = (draft!.tokens ?? 0) + event.usage.totalTokens
        break
      case 'done':
        done = true
        state.turns = [...state.turns, event.turn]
        state.plan = event.plan
        state.busy = false
        draft = undefined
        draftView = undefined
        draftContainer.replaceChildren()
        renderHistory()
        showStatus('已完成')
        break
      case 'error': throw new Error(event.message)
    }
    queueDraft()
  }

  try {
    await streamChat(id, message, ac.signal, onEvent)
    if (!done) throw new Error('响应提前结束，本轮未正常完成')
    await refresh()
  } catch (cause) {
    if (!done) {
      showStatus(ac.signal.aborted ? '已停止 · 本轮未保存' : '本轮未正常完成',
        ac.signal.aborted ? '' : cause instanceof Error ? cause.message : '请求失败')
    }
    await refresh()
  } finally {
    controller = undefined
    running = false
    updateControls()
    queueDraft()
    schedulePoll()
    prompt.focus()
  }
}

function resizePrompt() {
  prompt.style.height = 'auto'
  prompt.style.height = Math.min(prompt.scrollHeight, 150) + 'px'
  updateControls()
}

function updateTheme() {
  document.documentElement.classList.toggle('dark', dark)
  try { localStorage.setItem('mini-agent-theme', dark ? 'dark' : 'light') } catch { /* 不影响主题 */ }
  renderSidebars()
}

function openSessionDialog(kind: 'rename' | 'delete') {
  if (busy()) return
  menu.open = false
  dialogAction = kind
  required('dialog-title').textContent = kind === 'rename' ? '重命名会话' : '删除会话'
  required('dialog-description').textContent = kind === 'rename' ? '输入新的会话名称。' : '删除后无法从本地恢复此会话，请确认。'
  titleInput.hidden = kind !== 'rename'
  titleInput.value = kind === 'rename' ? currentTitle() : ''
  confirm.textContent = kind === 'rename' ? '保存' : '删除'
  confirm.className = 'rounded-lg px-4 py-2 text-sm font-medium ' + (kind === 'delete' ? 'bg-destructive text-destructive-foreground' : 'bg-primary text-primary-foreground')
  updateControls()
  sessionDialog.showModal()
  if (kind === 'rename') { titleInput.focus(); titleInput.select() }
}

required<HTMLFormElement>('session-form').addEventListener('submit', async event => {
  event.preventDefault()
  const id = state.sessionId
  if (!id) return
  const path = dialogAction === 'rename' ? '/api/sessions/rename' : '/api/sessions/delete'
  const body = dialogAction === 'rename' ? { sessionId: id, title: titleInput.value.trim() } : { sessionId: id }
  if (await action(path, body)) { sessionDialog.close(); notify('操作成功') }
})
titleInput.addEventListener('input', updateControls)
required<HTMLFormElement>('composer').addEventListener('submit', event => { event.preventDefault(); void send(prompt.value) })
prompt.addEventListener('input', resizePrompt)
prompt.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); void send(prompt.value) }
})
const sizeObserver = new ResizeObserver(() => { if (atBottom) afterRender() })
sizeObserver.observe(turnsContainer)
sizeObserver.observe(draftContainer)
scroller.addEventListener('scroll', () => {
  atBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 100
  required('jump-wrap').hidden = atBottom
}, { passive: true })

for (const sidebar of sidebars) {
  const input = slot<HTMLInputElement>(sidebar, '[data-search]')
  input.addEventListener('input', () => { query = input.value; renderSidebars() })
}

document.addEventListener('click', async event => {
  const target = event.target
  if (!(target instanceof Element)) return
  if (!menu.contains(target)) menu.open = false
  if (menu.contains(target) && busy() && target.closest('summary')) { event.preventDefault(); return }
  const button = target.closest<HTMLButtonElement>('button')
  if (!button || button.disabled) return
  if (button.hasAttribute('data-copy-code')) { void copy(button.closest('.code-box')?.querySelector('pre')?.textContent ?? ''); return }
  if (button.dataset.prompt) { prompt.value = button.dataset.prompt; resizePrompt(); prompt.focus(); return }
  if (button.dataset.session) {
    if (await action('/api/sessions/select', { id: button.dataset.session })) {
      showSidebar(!narrowSidebar.matches)
      prompt.value = ''
      resizePrompt()
    }
    return
  }
  switch (button.dataset.action) {
    case 'new':
      if (await action('/api/sessions/new', { sessionId: state.sessionId })) {
        if (narrowSidebar.matches) showSidebar(false)
        query = ''
        renderSidebars()
        displayPlan(false)
        prompt.value = ''
        resizePrompt()
        prompt.focus()
      }
      break
    case 'sidebar-open': showSidebar(true); break
    case 'sidebar-close': showSidebar(false); break
    case 'plan-toggle': displayPlan(narrowPlan.matches ? !mobilePlan.open : desktopPlan.hidden); break
    case 'plan-close': displayPlan(false); break
    case 'theme': dark = !dark; updateTheme(); break
    case 'rename': openSessionDialog('rename'); break
    case 'delete': openSessionDialog('delete'); break
    case 'dialog-close': sessionDialog.close(); break
    case 'stop': controller?.abort(); break
    case 'jump': goBottom(); break
  }
})

for (const dialog of [mobileSidebar, mobilePlan, sessionDialog]) {
  dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close() })
}
mobilePlan.addEventListener('close', syncPlanButton)
narrowSidebar.addEventListener('change', event => { if (!event.matches && mobileSidebar.open) mobileSidebar.close() })
narrowPlan.addEventListener('change', event => { if (!event.matches && mobilePlan.open) mobilePlan.close(); syncPlanButton() })
window.addEventListener('keydown', event => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    showSidebar(true)
    slot<HTMLInputElement>(narrowSidebar.matches ? mobileSidebarContent : desktopSidebar, '[data-search]').focus()
  }
})
window.addEventListener('pagehide', () => {
  controller?.abort()
  clearTimeout(pollTimer)
  sizeObserver.disconnect()
})

updateTheme()
void refresh().finally(() => {
  loading = false
  renderHistory()
  renderSidebars()
  updateControls()
})
