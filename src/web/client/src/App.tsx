import { useEffect,useRef,useState,memo,lazy,Suspense, type FormEvent, type ReactNode } from 'react'
import { ArrowUp, Check, ChevronDown, ChevronRight, Circle, Copy, Ellipsis, FolderOpen, ListChecks, MessageCircle, Moon, PanelLeft, Plus, Search, ShieldCheck, Square, SquarePen, Sun, X, LoaderCircle, Settings, FileText, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Collapsible,CollapsibleContent,CollapsibleTrigger } from '@/components/ui/collapsible'
import { Dialog,DialogContent,DialogDescription,DialogHeader,DialogTitle } from '@/components/ui/dialog'
import { Sheet,SheetContent,SheetDescription,SheetTitle } from '@/components/ui/sheet'
import { DropdownMenu,DropdownMenuContent,DropdownMenuItem,DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { useWorkbench } from './use-workbench'
import type { WebState, WebTurn } from '../../contracts'
import type { PlanStep } from '../../../advanced/plan'

function Mark({mini=false}:{mini?:boolean}){return <span className={cn("grid shrink-0 place-items-center rounded-[10px] border bg-background font-extrabold tracking-[-.08em]",mini?"size-8 text-[16px]":"size-9 text-[20px]")}>m</span>}
function IconButton({label,children,onClick,disabled,className}:{label:string;children:ReactNode;onClick?:()=>void;disabled?:boolean;className?:string}){
  return <Button variant="ghost" size="icon" title={label} aria-label={label} onClick={onClick} disabled={disabled} className={cn("size-9 shrink-0 rounded-lg text-muted-foreground hover:text-foreground",className)}>{children}</Button>
}
function formatTime(ms?:number){return ms===undefined?'—':ms<1000?ms+' ms':(ms/1000).toFixed(1)+' s'}
function CopyButton({value,label='复制',className}:{value:()=>string;label?:string;className?:string}){
  const [copied,setCopied]=useState(false)
  async function copy(){try{await navigator.clipboard.writeText(value());setCopied(true);setTimeout(()=>setCopied(false),1200)}catch{setCopied(false)}}
  return <button className={cn("inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent",className)} title={label} aria-label={label} onClick={()=>void copy()}>{copied?<Check className="size-3.5"/>:<Copy className="size-3.5"/>}{label==='复制代码'||copied?(copied?'已复制':'复制'):null}</button>
}
const Markdown=lazy(()=>import('./components/markdown'))
function ToolTrace({turn,live}:{turn:WebTurn;live:boolean}){
  const [open,setOpen]=useState(live)
  if(!turn.tools.length&&!turn.compacted)return null
  const successful=turn.tools.filter(t=>t.status==='success').length
  return <Collapsible open={open} onOpenChange={setOpen} className="my-3 overflow-hidden rounded-xl border bg-background">
    <CollapsibleTrigger asChild><button className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left text-xs text-muted-foreground hover:bg-muted/50" aria-label="展开工具调用记录">{live&&turn.tools.some(t=>t.status==='running')?<LoaderCircle className="size-4 animate-spin text-emerald-600"/>:<Check className="size-4 text-emerald-600"/>}<span>已调用 {turn.tools.length} 个工具{turn.tools.length!==successful?' · '+successful+' 成功':''}</span>{turn.durationMs!==undefined&&<span>{formatTime(turn.durationMs)}</span>}{turn.compacted!==undefined&&<span>已压缩上下文</span>}<ChevronRight className={cn("ml-auto size-4 transition-transform motion-reduce:transition-none",open&&"rotate-90")}/></button></CollapsibleTrigger>
    <CollapsibleContent className="border-t">
      {turn.tools.map(tool=><div key={tool.id} className="grid grid-cols-[18px_minmax(0,1fr)_auto] items-center gap-2 border-b px-3 py-2.5 text-xs last:border-0">
        {tool.status==='running'?<LoaderCircle className="size-4 animate-spin text-muted-foreground"/>:tool.status==='success'?<Check className="size-4 text-emerald-600"/>:<X className="size-4 text-destructive"/>}
        <div className="min-w-0"><span className="block font-medium break-all">{tool.name}</span>{tool.detail&&<span className="block break-all text-muted-foreground">{tool.detail}</span>}{tool.code&&<span className="text-destructive">{tool.code}</span>}</div>
        <div className="text-right text-muted-foreground"><span>{tool.status==='running'?'运行中':formatTime(tool.durationMs)}</span><span className="block text-[10px]">步骤 {tool.step}</span></div>
      </div>)}
    </CollapsibleContent>
  </Collapsible>
}
const Turn=memo(function Turn({turn,live=false,status}:{turn:WebTurn;live?:boolean;status?:string}){
  return <div className="flex flex-col gap-7">
    <div className="flex justify-end"><div className="max-w-[86%] whitespace-pre-wrap break-words rounded-[22px] rounded-br-sm bg-muted px-4 py-3 text-[15px] leading-7">{turn.user}</div></div>
    <div className="grid grid-cols-[32px_minmax(0,1fr)] items-start gap-3 max-sm:grid-cols-[27px_minmax(0,1fr)] max-sm:gap-2"><Mark mini/><div className="min-w-0">
      <div className="mb-2 flex items-center gap-2 text-sm font-semibold">Mini Agent <span className="text-xs font-normal text-muted-foreground">{live?status??'正在生成':turn.durationMs!==undefined?formatTime(turn.durationMs):''}</span></div>
      <ToolTrace turn={turn} live={live}/>
      {turn.assistant?<Suspense fallback={<p className="whitespace-pre-wrap break-words">{turn.assistant}</p>}><Markdown content={turn.assistant}/></Suspense>:<p className="flex items-center gap-2 text-sm text-muted-foreground">{live?<><LoaderCircle className="size-4 animate-spin"/>等待模型回复…</>:'（本轮没有文本回复）'}</p>}
      {!live&&<div className="mt-2 flex items-center"><CopyButton value={()=>turn.assistant} label="复制回答"/></div>}
    </div></div>
  </div>
})
function PlanPanel({plan,last,close}:{plan:PlanStep[];last?:WebTurn;close:()=>void}){
  const completed=plan.filter(s=>s.status==='completed').length
  return <div className="flex h-full min-h-0 flex-col bg-background">
    <div className="flex h-15 shrink-0 items-center justify-between border-b px-4"><strong>任务计划</strong><IconButton label="关闭任务计划" onClick={close}><X className="size-4"/></IconButton></div>
    <div className="min-h-0 flex-1 overflow-auto p-5">
      <span className="text-xs font-medium text-muted-foreground">当前任务</span>
      <h2 className="mt-2 text-lg font-semibold tracking-tight break-words">{plan.length?'执行计划':'暂无任务计划'}</h2>
      {!plan.length?<p className="mt-3 text-sm leading-6 text-muted-foreground">复杂任务中，Agent 会创建并更新计划。你也可以直接要求它制定计划。</p>:<>
        <div className="mt-4 flex items-center justify-between text-xs"><span className="text-emerald-600 dark:text-emerald-400">{completed===plan.length?'全部完成':'进行中'}</span><span className="text-muted-foreground">{completed} / {plan.length}</span></div>
        <progress className="plan-progress mt-2 w-full" max={plan.length} value={completed}/>
        <ol className="mt-5 space-y-5">{plan.map(step=><li className="flex items-start gap-2.5" key={step.id}><span className={cn("grid size-6 shrink-0 place-items-center rounded-full",step.status==='completed'?"bg-emerald-600/10 text-emerald-600":"bg-muted text-muted-foreground")}>{step.status==='completed'?<Check className="size-3.5"/>:step.status==='in_progress'?<LoaderCircle className="size-3.5 animate-spin"/>:<Circle className="size-3.5"/>}</span><div><p className="text-sm font-medium leading-6 break-words">{step.title}</p><p className="text-xs text-muted-foreground">{{pending:'待开始',in_progress:'进行中',completed:'已完成'}[step.status]}</p></div></li>)}</ol>
      </>}
      <div className="mt-6 border-t pt-5"><span className="text-xs text-muted-foreground">最近一次运行</span><div className="mt-3 grid grid-cols-2 gap-2">{[['工具调用',last?String(last.tools.length)+' 次':'—'],['耗时',formatTime(last?.durationMs)],['Token',last?.tokens?.toLocaleString()??'未返回'],['压缩消息',String(last?.compacted??0)]].map(([label,value])=><div key={label} className="rounded-xl border p-3"><small className="block text-xs text-muted-foreground">{label}</small><strong className="mt-1 block text-sm tabular-nums">{value}</strong></div>)}</div></div>
      <div className="mt-5 flex gap-2 rounded-lg bg-muted/60 p-3 text-xs leading-5 text-muted-foreground"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-emerald-600"/>Web 为只读模式，文件写入、命令执行应使用 CLI 并逐次授权。</div>
    </div>
  </div>
}
function Sidebar({state,busy,close,newChat,search,select,theme,changeTheme,settings}:{state:WebState;busy:boolean;close:()=>void;newChat:()=>void;search:()=>void;select:(id:string)=>void;theme:string;changeTheme:()=>void;settings:()=>void}){
  const today=new Date().toDateString()
  const groups=[{label:'今天',sessions:state.sessions.filter(s=>new Date(s.savedAt).toDateString()===today)},{label:'更早',sessions:state.sessions.filter(s=>new Date(s.savedAt).toDateString()!==today)}]
  return <div className="flex h-full min-h-0 w-full flex-col gap-4 bg-sidebar px-3 pb-3 pt-3.5">
    <div className="flex items-center justify-between px-1"><div className="flex items-center gap-2 text-[15px] font-bold tracking-tight"><Mark mini/>mini-agent</div><IconButton label="收起侧栏" onClick={close}><PanelLeft className="size-5"/></IconButton></div>
    <div className="grid gap-1"><Button variant="ghost" disabled={busy} className="justify-start gap-3 px-2.5" onClick={newChat}><SquarePen className="size-[18px] text-muted-foreground"/>新对话</Button><Button variant="ghost" className="justify-start gap-3 px-2.5" onClick={search}><Search className="size-[18px] text-muted-foreground"/>搜索会话<span className="ml-auto text-xs text-muted-foreground">⌘ K</span></Button></div>
    <div className="flex items-center gap-2.5 rounded-xl border p-3"><FolderOpen className="size-5 shrink-0 text-muted-foreground"/><div className="min-w-0"><p className="truncate text-sm font-medium" title={state.workspace}>{state.workspace?.split(/[/\\]/).filter(Boolean).at(-1)??'本地工作台'}</p><p className="mt-0.5 text-xs text-muted-foreground">{state.mode}</p></div></div>
    <nav className="min-h-0 flex-1 overflow-auto" aria-label="历史会话">{groups.map(group=>group.sessions.length>0&&<section key={group.label} className="mb-5"><h3 className="mb-1 px-2 text-xs font-medium text-muted-foreground">{group.label}</h3>{group.sessions.map(session=><button key={session.id} disabled={busy} onClick={()=>select(session.id)} title={session.title} className={cn("flex w-full items-center gap-2 rounded-lg px-2.5 py-2.5 text-left text-sm hover:bg-sidebar-accent disabled:opacity-60",session.id===state.sessionId?"bg-sidebar-accent font-medium":"text-muted-foreground")}><MessageCircle className="size-4 shrink-0"/><span className="truncate">{session.title}</span></button>)}</section>)}</nav>
    <div className="mt-auto grid gap-1 border-t pt-2"><div className="flex items-center gap-2 px-2.5 py-2 text-xs text-muted-foreground"><span className="size-2 rounded-full bg-emerald-600"/>本地运行 · {state.persistent?'会话已保存':'临时会话'}</div><Button variant="ghost" className="justify-start gap-3 px-2.5" onClick={changeTheme}>{theme==='dark'?<Sun className="size-[18px]"/>:<Moon className="size-[18px]"/>}{theme==='dark'?'切换浅色模式':'切换深色模式'}</Button><Button variant="ghost" className="justify-start gap-3 px-2.5" onClick={settings}><Settings className="size-[18px]"/>设置</Button></div>
  </div>
}
type Modal='search'|'settings'|'rename'|'delete'|'reset'|null
const starters=[{icon:FileText,title:'分析 Agent Loop',text:'请解释 mini-agent 的 Agent Loop 关键链路'},{icon:ListChecks,title:'制定任务计划',text:'请制定一个 Agent Runtime 的学习计划'},{icon:ShieldCheck,title:'理解权限边界',text:'请说明只读 Agent 的权限边界'}]
export function App(){
  const work=useWorkbench(),{state,draft,busy,running,loading,error,status}=work
  const [prompt,setPrompt]=useState(''),[desktopSidebar,setDesktopSidebar]=useState(true),[desktopPlan,setDesktopPlan]=useState(false),[mobileSidebar,setMobileSidebar]=useState(false),[mobilePlan,setMobilePlan]=useState(false),[modal,setModal]=useState<Modal>(null),[query,setQuery]=useState(''),[title,setTitle]=useState('')
  const [theme,setTheme]=useState(()=>{try{return localStorage.getItem('mini-agent-theme')??(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light')}catch{return 'light'}})
  const scroller=useRef<HTMLDivElement>(null),input=useRef<HTMLTextAreaElement>(null),stick=useRef(true),previousPlan=useRef(false)
  const [atBottom,setAtBottom]=useState(true)
  const activeTitle=state.sessions.find(s=>s.id===state.sessionId)?.title??'新对话'
  const latest=draft??state.turns.at(-1)
  useEffect(()=>{document.documentElement.classList.toggle('dark',theme==='dark');try{localStorage.setItem('mini-agent-theme',theme)}catch{/* 不影响主题 */}},[theme])
  useEffect(()=>{if(stick.current&&scroller.current)scroller.current.scrollTop=scroller.current.scrollHeight},[state.turns,draft])
  useEffect(()=>{if(state.sessionId){stick.current=true;setDesktopPlan(state.plan.length>0&&matchMedia('(min-width: 900px)').matches);requestAnimationFrame(()=>{if(scroller.current)scroller.current.scrollTop=scroller.current.scrollHeight})}},[state.sessionId])
  useEffect(()=>{const has=state.plan.length>0;if(has&&!previousPlan.current&&matchMedia('(min-width: 900px)').matches)setDesktopPlan(true);previousPlan.current=has},[state.plan.length])
  useEffect(()=>{const handle=(e:KeyboardEvent)=>{if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){e.preventDefault();setQuery('');setModal('search')}};window.addEventListener('keydown',handle);return()=>window.removeEventListener('keydown',handle)},[])
  useEffect(()=>{const el=input.current;if(el){el.style.height='auto';el.style.height=Math.min(el.scrollHeight,150)+'px'}},[prompt])
  useEffect(()=>{const query=matchMedia('(min-width: 900px)');const changed=()=>{if(query.matches){setMobileSidebar(false);setMobilePlan(false)}};query.addEventListener('change',changed);return()=>query.removeEventListener('change',changed)},[])
  function changeTheme(){setTheme(t=>t==='dark'?'light':'dark')}
  async function newChat(){if(await work.action('/api/sessions/new',{sessionId:state.sessionId})){setPrompt('');setDesktopPlan(false);setMobileSidebar(false);setModal(null);input.current?.focus()}}
  async function select(id:string){if(await work.action('/api/sessions/select',{id})){setPrompt('');setMobileSidebar(false);setModal(null)}}
  async function confirmAction(){const route=modal==='reset'?'/api/reset':modal==='delete'?'/api/sessions/delete':'/api/sessions/rename';if(await work.action(route,{sessionId:state.sessionId,...(modal==='rename'?{title}:{})})){setModal(null);if(modal!=='rename')setPrompt('');if(modal==='reset')setDesktopPlan(false)}}
  function submit(e?:FormEvent){e?.preventDefault();if(!prompt.trim()||busy)return;const value=prompt.trim();setPrompt('');stick.current=true;void work.send(value)}
  const sidebarProps={state,busy,close:()=>{setDesktopSidebar(false);setMobileSidebar(false)},newChat:()=>void newChat(),search:()=>{setMobileSidebar(false);setQuery('');setModal('search')},select:(id:string)=>void select(id),theme,changeTheme,settings:()=>{setMobileSidebar(false);setModal('settings')}}
  return <div className="flex h-dvh min-h-0 overflow-hidden bg-background text-foreground">
    {desktopSidebar&&<aside className="hidden w-[248px] shrink-0 border-r md:flex"><Sidebar {...sidebarProps}/></aside>}
    <Sheet open={mobileSidebar} onOpenChange={setMobileSidebar}><SheetContent side="left" className="w-[280px] p-0 md:hidden" showCloseButton={false}><SheetTitle className="sr-only">历史会话</SheetTitle><SheetDescription className="sr-only">管理本地会话</SheetDescription><Sidebar {...sidebarProps} close={()=>setMobileSidebar(false)}/></SheetContent></Sheet>
    <main className="relative flex min-w-0 flex-1 flex-col">
      <header className="flex h-15 shrink-0 items-center justify-between gap-2 px-3 sm:px-4">
        <div className="flex min-w-0 items-center gap-1.5">
          <div className="md:hidden"><IconButton label="展开会话侧栏" onClick={()=>setMobileSidebar(true)}><PanelLeft className="size-5"/></IconButton></div>
          {!desktopSidebar&&<div className="hidden md:block"><IconButton label="展开侧栏" onClick={()=>setDesktopSidebar(true)}><PanelLeft className="size-5"/></IconButton></div>}
          <button onClick={()=>setModal('settings')} className="flex items-center gap-1 rounded-lg px-2 py-1.5 text-[17px] font-semibold tracking-tight hover:bg-muted whitespace-nowrap">Mini Agent <ChevronDown className="size-4 text-muted-foreground"/></button><span className="hidden max-w-40 truncate text-xs text-muted-foreground lg:block" title={state.model}>{state.model||'未配置模型'}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Badge variant="secondary" className="rounded-full bg-emerald-600/10 px-2 py-1.5 text-emerald-700 dark:text-emerald-400"><ShieldCheck className="size-3.5"/><span className="hidden sm:inline">只读模式</span></Badge>
          <Button variant="outline" size="sm" className="rounded-full px-2.5 md:px-3" onClick={()=>matchMedia('(min-width: 900px)').matches?setDesktopPlan(v=>!v):setMobilePlan(true)}><ListChecks className="size-4"/><span>计划</span>{state.plan.length>0&&<span className="text-xs text-muted-foreground">{state.plan.filter(s=>s.status==='completed').length}/{state.plan.length}</span>}</Button>
          <DropdownMenu><DropdownMenuTrigger asChild><Button variant="ghost" size="icon" title="会话操作" aria-label="会话操作" disabled={busy}><Ellipsis className="size-5"/></Button></DropdownMenuTrigger><DropdownMenuContent align="end"><DropdownMenuItem onSelect={()=>{setTitle(activeTitle);setModal('rename')}}><SquarePen className="size-4"/>重命名</DropdownMenuItem><DropdownMenuItem onSelect={()=>setModal('reset')}><FileText className="size-4"/>清空当前会话</DropdownMenuItem><DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={()=>setModal('delete')}><Trash2 className="size-4"/>删除会话</DropdownMenuItem></DropdownMenuContent></DropdownMenu>
        </div>
      </header>
      <div ref={scroller} onScroll={()=>{const el=scroller.current;if(el){stick.current=el.scrollHeight-el.scrollTop-el.clientHeight<100;setAtBottom(stick.current)}}} className="min-h-0 flex-1 overflow-y-auto">
        {state.turns.length||draft?<div className="mx-auto flex w-full max-w-[800px] flex-col gap-9 px-4 pb-9 pt-8 sm:px-7"><p className="text-center text-xs text-muted-foreground">{activeTitle}</p>{state.turns.map(turn=><Turn key={turn.id} turn={turn}/>)}{draft&&<Turn turn={draft} live={running} status={status}/>}</div>:<div className="mx-auto flex min-h-full max-w-[760px] flex-col items-center justify-center px-5 pb-10 text-center"><Mark/><h1 className="mt-5 text-[26px] font-semibold tracking-tight sm:text-[30px]">{loading?'正在加载工作台…':'今天想完成什么？'}</h1><p className="mt-2 text-sm leading-6 text-muted-foreground">分析代码、规划任务，或探索 Agent 的运行机制。</p><div className="mt-7 grid w-full max-w-[630px] grid-cols-1 gap-2 sm:grid-cols-3">{starters.map(({icon:Icon,title,text})=><button className="flex flex-col gap-2 rounded-xl border p-3 text-left text-sm hover:bg-muted/50" key={title} disabled={busy} onClick={()=>{setPrompt(text);input.current?.focus()}}><Icon className="size-4.5 text-muted-foreground"/><span className="font-medium">{title}</span><span className="text-xs leading-5 text-muted-foreground">{text}</span></button>)}</div></div>}
      </div>
      <div className="shrink-0 bg-background px-3 pb-[max(10px,env(safe-area-inset-bottom))] sm:px-6">
        <div className="mx-auto max-w-[748px]">
          {!atBottom&&<div className="text-center"><Button className="mb-2 rounded-full" variant="outline" size="sm" onClick={()=>{stick.current=true;if(scroller.current)scroller.current.scrollTop=scroller.current.scrollHeight}}>跳到最新消息</Button></div>}
          {error&&<div role="alert" className="mb-2 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">{error}</div>}
          {status&&<p className="pb-1.5 pl-3 text-xs text-muted-foreground" role="status">{status}</p>}
          <form className="rounded-3xl border bg-background p-2.5 shadow-[0_8px_28px_#00000009] focus-within:border-muted-foreground/50 sm:p-3" onSubmit={submit}>
            <Textarea ref={input} value={prompt} onChange={e=>setPrompt(e.target.value)} rows={1} maxLength={8000} aria-label="消息" placeholder="向 Mini Agent 提问…" className="min-h-9 max-h-[150px] resize-none border-0 bg-transparent px-2 py-1.5 text-[15px] shadow-none focus-visible:ring-0" onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();submit()}}}/>
            <div className="mt-1.5 flex items-center gap-2"><Button size="icon" variant="outline" type="button" aria-label="工作区信息" title="工作区信息" className="size-8 rounded-full" onClick={()=>setModal('settings')}><Plus className="size-4"/></Button><Badge variant="outline" className="rounded-full px-2 py-1.5 text-muted-foreground"><ShieldCheck className="size-3.5"/>只读</Badge><span className="ml-auto hidden text-xs text-muted-foreground sm:block">Enter 发送 · Shift + Enter 换行</span>{running?<Button type="button" size="icon" aria-label="停止生成" title="停止生成" className="ml-auto size-9 rounded-full sm:ml-1" onClick={work.stop}><Square className="size-4 fill-current"/></Button>:<Button type="submit" size="icon" aria-label="发送" title="发送" className="ml-auto size-9 rounded-full sm:ml-1" disabled={busy||!prompt.trim()}><ArrowUp className="size-5"/></Button>}</div>
          </form><p className="pt-2.5 text-center text-[11px] leading-4 text-muted-foreground">本地只读 Agent · 模型可能出现错误，请核实重要信息。</p>
        </div>
      </div>
    </main>
    {desktopPlan&&<aside className="hidden w-[300px] shrink-0 border-l min-[900px]:block"><PlanPanel plan={state.plan} last={latest} close={()=>setDesktopPlan(false)}/></aside>}
    <Sheet open={mobilePlan} onOpenChange={setMobilePlan}><SheetContent side="right" className="w-[min(88vw,340px)] p-0 min-[900px]:hidden" showCloseButton={false}><SheetTitle className="sr-only">任务计划</SheetTitle><SheetDescription className="sr-only">当前计划和运行概况</SheetDescription><PlanPanel plan={state.plan} last={latest} close={()=>setMobilePlan(false)}/></SheetContent></Sheet>
    <Dialog open={modal!==null} onOpenChange={open=>{if(!open)setModal(null)}}><DialogContent className="max-w-md">
      <DialogHeader><DialogTitle>{{search:'搜索会话',settings:'工作台设置',rename:'重命名会话',delete:'删除会话',reset:'清空会话'}[modal??'settings']}</DialogTitle><DialogDescription>{modal==='settings'?'模型与工作区由服务端配置。':modal==='search'?'搜索当前运行配置下的本地历史。':modal==='delete'?'删除后将无法从本地恢复，请确认。':modal==='reset'?'清空当前会话的消息与计划。':'输入新的会话名称。'}</DialogDescription></DialogHeader>
      {modal==='search'&&<><input className="w-full rounded-lg border bg-muted px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-ring" autoFocus type="search" aria-label="搜索会话" placeholder="搜索会话标题…" value={query} onChange={e=>setQuery(e.target.value)}/><div className="max-h-72 space-y-1 overflow-auto">{state.sessions.filter(s=>s.title.toLowerCase().includes(query.toLowerCase())).map(s=><Button disabled={busy} key={s.id} variant="ghost" className="w-full justify-start truncate" onClick={()=>void select(s.id)}><MessageCircle className="size-4"/>{s.title}</Button>)}</div></>}
      {modal==='settings'&&<div className="space-y-3 text-sm">{[['模型',state.model||'未配置'],['工作区',state.workspace??'未指定'],['运行模式',state.mode],['权限','只读 · 写入与命令仅 CLI'],['存储',state.persistent?'本地会话文件':'仅本次运行'],['API Key','服务端 .env（不显示）']].map(([k,v])=><div key={k} className="flex justify-between gap-3 border-b pb-3"><span className="shrink-0 text-muted-foreground">{k}</span><strong className="max-w-[70%] break-all text-right font-medium">{v}</strong></div>)}<Button variant="outline" onClick={changeTheme}>切换浅色 / 深色</Button></div>}
      {modal==='rename'&&<input autoFocus aria-label="会话名称" maxLength={100} className="w-full rounded-lg border bg-background px-3 py-2.5 outline-none focus:ring-2 focus:ring-ring" value={title} onChange={e=>setTitle(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&title.trim())void confirmAction()}}/>}
      {['rename','delete','reset'].includes(modal??'')&&<div className="flex justify-end gap-2"><Button variant="outline" onClick={()=>setModal(null)}>取消</Button><Button variant={modal==='delete'?'destructive':'default'} disabled={busy||(modal==='rename'&&!title.trim())} onClick={()=>void confirmAction()}>{modal==='rename'?'保存':modal==='delete'?'删除':'清空'}</Button></div>}
    </DialogContent></Dialog>
  </div>
}
