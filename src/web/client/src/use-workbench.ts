import { useCallback, useEffect, useRef, useState } from 'react'
import type { WebEvent, WebState, WebTurn, ToolTrace } from '../../contracts'
import type { PlanStep } from '../../../advanced/plan'

const initial:WebState={model:'',mode:'本地对话',sessions:[],turns:[],plan:[],busy:false,persistent:false}
async function readJson(response:Response){
  const value=await response.json()
  if(!response.ok)throw new Error(value.error??'请求失败')
  return value as WebState
}
function upsert(tools:ToolTrace[],tool:ToolTrace){const index=tools.findIndex(item=>item.id===tool.id);return index<0?[...tools,tool]:tools.map(item=>item.id===tool.id?tool:item)}

/** 前端仅消费公开 Web 事件，核心模型与工具状态由服务端持有。 */
export function useWorkbench(){
  const [state,setState]=useState(initial),[draft,setDraft]=useState<WebTurn|null>(null),[running,setRunning]=useState(false),[acting,setActing]=useState(false),[loading,setLoading]=useState(true),[error,setError]=useState(''),[status,setStatus]=useState('')
  const controller=useRef<AbortController|null>(null),lock=useRef(false)
  const refresh=useCallback(async()=>{const next=await readJson(await fetch('/api/state'));setState(next);return next},[])
  useEffect(()=>{refresh().catch(e=>setError(e.message)).finally(()=>setLoading(false));return()=>controller.current?.abort()},[refresh])
  useEffect(()=>{if(state.busy&&!running){const timer=setTimeout(()=>void refresh().catch(()=>{}),700);return()=>clearTimeout(timer)}},[state.busy,running,refresh])

  async function action(path:string,body:Record<string,unknown>={}){
    if(lock.current||state.busy)return false
    lock.current=true;setActing(true);setError('');setStatus('')
    try{
      const next=await readJson(await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}))
      setState(next);setDraft(null);return true
    }catch(e){setError(e instanceof Error?e.message:'操作失败');return false}
    finally{lock.current=false;setActing(false)}
  }
  async function send(message:string){
    if(lock.current||state.busy||!message.trim())return
    const ac=new AbortController();controller.current=ac;lock.current=true;setRunning(true);setError('');setStatus('正在思考…')
    const turn:WebTurn={id:crypto.randomUUID(),user:message.trim(),assistant:'',createdAt:new Date().toISOString(),tools:[]}
    setDraft({...turn})
    let done=false
    let currentPlan:PlanStep[]=state.plan
    const update=()=>setDraft({...turn,tools:[...turn.tools]})
    const handle=(event:WebEvent)=>{
      switch(event.type){
        case 'text-delta':turn.assistant+=event.text;update();setStatus('正在生成…');break
        case 'tool-start':turn.tools=upsert(turn.tools,event.tool);update();setStatus('正在调用 '+event.tool.name);break
        case 'tool-result':turn.tools=upsert(turn.tools,event.tool);update();setStatus(event.tool.status==='success'?'工具已完成':'工具执行失败');break
        case 'plan':currentPlan=event.plan;setState(s=>({...s,plan:currentPlan}));break
        case 'usage':turn.tokens=(turn.tokens??0)+event.usage.totalTokens;update();break
        case 'context-compacted':turn.compacted=(turn.compacted??0)+event.removedMessages;update();setStatus('已压缩较早历史');break
        case 'done':done=true;setState(s=>({...s,turns:[...s.turns,event.turn],plan:event.plan,busy:false}));setDraft(null);setStatus('已完成');break
        case 'error':throw new Error(event.message)
      }
    }
    try{
      const response=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sessionId:state.sessionId,message:turn.user}),signal:ac.signal})
      if(!response.ok){const value=await response.json();throw new Error(value.error??'请求失败')}
      if(!response.body)throw new Error('未收到响应流')
      const reader=response.body.getReader(),decoder=new TextDecoder();let buffer=''
      try{
        while(true){
          const {value,done:end}=await reader.read()
          buffer+=decoder.decode(value,{stream:!end})
          const lines=buffer.split('\n');buffer=lines.pop()??''
          for(const line of lines)if(line.trim())handle(JSON.parse(line))
          if(end)break
        }
        if(buffer.trim())handle(JSON.parse(buffer))
      }finally{await reader.cancel().catch(()=>{})}
      if(!done)throw new Error('响应提前结束，未完成轮次不会保存')
      await refresh()
    }catch(e){
      if(!done){setStatus(ac.signal.aborted?'已停止 · 本轮未保存':'本轮未正常完成');if(!ac.signal.aborted)setError(e instanceof Error?e.message:'请求失败');update()}
      else setError('回复完成，但刷新会话列表失败')
      await refresh().catch(()=>{})
    }finally{controller.current=null;lock.current=false;setRunning(false)}
  }
  return {state,draft,running,loading,error,status,busy:loading||acting||running||state.busy,send,stop:()=>controller.current?.abort(),action,refresh}
}
