const $ = id => document.getElementById(id)
const messages = $('messages'), status = $('status'), prompt = $('prompt')
let controller
function bubble(role, content) {
  messages.querySelector('.welcome')?.remove()
  const element = document.createElement('div')
  element.className = 'bubble ' + role
  element.textContent = content
  messages.append(element)
  messages.scrollTop = messages.scrollHeight
  return element
}
function renderPlan(steps) {
  $('plan').replaceChildren()
  for (const step of steps.length ? steps : [{ title: '暂无计划', status: 'pending' }]) {
    const li = document.createElement('li')
    li.textContent = ({ completed: '✓ ', in_progress: '◉ ', pending: '○ ' }[step.status] ?? '') + step.title
    $('plan').append(li)
  }
}
async function refresh() {
  const res = await fetch('/api/state')
  if (!res.ok) throw new Error('无法加载会话')
  const data = await res.json()
  $('model').textContent = data.model
  $('mode').textContent = data.mode
  $('session').textContent = data.sessionId ? '会话：' + data.sessionId : '临时会话'
  if (data.messages.length) { messages.replaceChildren(); data.messages.forEach(item => bubble(item.role, item.content)) }
  else if (!messages.querySelector('.welcome')) { messages.replaceChildren(); bubble('notice', '开始新的会话') }
  renderPlan(data.plan)
}
function busy(value) { $('send').disabled = value; $('reset').disabled = value; $('stop').hidden = !value }
$('composer').addEventListener('submit', async event => {
  event.preventDefault()
  const message = prompt.value.trim()
  if (!message || controller) return
  controller = new AbortController()
  busy(true); prompt.value = ''; status.textContent = '正在思考…'
  bubble('user', message)
  const answer = bubble('assistant', '')
  let failed = false
  try {
    const res = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message }), signal: controller.signal })
    if (!res.ok || !res.body) throw new Error('请求失败（' + res.status + '）')
    const reader = res.body.getReader(), decoder = new TextDecoder()
    let buffer = ''
    const handle = item => {
      if (item.type === 'text-delta') { answer.textContent += item.text; messages.scrollTop = messages.scrollHeight }
      if (item.type === 'tool-start') status.textContent = '执行工具：' + item.name
      if (item.type === 'tool-result') status.textContent = item.name + (item.ok ? ' · 完成' : ' · 未执行或失败')
      if (item.type === 'context-compacted') status.textContent = '已压缩较早对话'
      if (item.type === 'done') { renderPlan(item.plan); status.textContent = '已完成' }
      if (item.type === 'error') { failed = true; status.textContent = item.message }
    }
    while (true) {
      const { value, done } = await reader.read()
      buffer += decoder.decode(value, { stream: !done })
      const lines = buffer.split('\n'); buffer = lines.pop() ?? ''
      for (const line of lines) if (line) handle(JSON.parse(line))
      if (done) break
    }
    if (buffer.trim()) handle(JSON.parse(buffer))
    if (!answer.textContent && !failed) answer.textContent = '（本轮无文本输出）'
  } catch (error) {
    failed = true
    status.textContent = error.name === 'AbortError' ? '已停止，未完成轮次不会保存' : '请求失败：' + error.message
  } finally {
    if (failed) answer.textContent += '\n（本轮未正常完成）'
    controller = undefined; busy(false); prompt.focus()
  }
})
$('stop').addEventListener('click', () => controller?.abort())
$('reset').addEventListener('click', async () => {
  if (!confirm('清空当前会话和计划？')) return
  busy(true)
  try {
    const response = await fetch('/api/reset', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    if (!response.ok) throw new Error('清空失败')
    messages.replaceChildren(); await refresh(); status.textContent = '会话已清空'
  } catch (error) { status.textContent = error.message }
  finally { busy(false) }
})
prompt.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); $('composer').requestSubmit() }
})
refresh().catch(error => { status.textContent = error.message })
