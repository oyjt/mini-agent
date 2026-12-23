import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { once } from 'node:events'
import { z } from 'zod'
import type { ChatSession } from '../core/session.ts'
import type { PlanStore } from '../advanced/plan.ts'
import type { SubagentRunner } from '../advanced/subagent.ts'
import type { SessionStore } from '../production/store.ts'
import { WebSessionManager, displayUser, restoreTurns, safeDetail, boundTurns } from './sessions.ts'
import type { ToolTrace, WebTurn, WebEvent } from './contracts.ts'

interface WebOptions {
  session?: ChatSession
  plan?: PlanStore
  subagent?: SubagentRunner
  store?: SessionStore
  sessionId?: string
  manager?: WebSessionManager
  model: string
  workspace?: string
}

const dist = new URL('../../.mini-agent-web-dist/', import.meta.url)
const bodySchema = z.strictObject({ message: z.string().trim().min(1).max(8000), sessionId: z.string().max(64).optional() })
const idSchema=z.strictObject({id:z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)})
const renameSchema=z.strictObject({sessionId:z.string().max(64),title:z.string().trim().min(1).max(100)})
const currentSchema=z.strictObject({sessionId:z.string().max(64).optional()})

function json(res:ServerResponse,status:number,data:unknown){
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'})
  res.end(JSON.stringify(data))
}
async function requestBody(req:IncomingMessage,res:ServerResponse):Promise<{ok:true;value:unknown}|{ok:false}>{
  const chunks:Buffer[]=[];let size=0
  for await(const part of req){
    const chunk=Buffer.from(part);size+=chunk.length
    if(size>32768){json(res,413,{error:'请求体过大'});return {ok:false}}
    chunks.push(chunk)
  }
  try{return {ok:true,value:JSON.parse(Buffer.concat(chunks).toString('utf8'))}}
  catch{json(res,400,{error:'无效 JSON'});return {ok:false}}
}
function staticAsset(url:string):{path:string;type:string}|undefined{
  if(url==='/')return {path:'index.html',type:'text/html; charset=utf-8'}
  if(!/^\/assets\/[A-Za-z0-9_.-]+\.(js|css|svg|woff2)$/.test(url))return undefined
  const ext=url.split('.').at(-1)
  return {path:url.slice(1),type:ext==='js'?'text/javascript; charset=utf-8':ext==='css'?'text/css; charset=utf-8':ext==='svg'?'image/svg+xml':'font/woff2'}
}

/** 本机只读工作台：同源请求、串行会话操作、安全工具摘要。 */
export async function startWebServer(options:WebOptions,port=3000){
  const manager=options.manager
  if(!manager&&!options.session)throw new Error('缺少 Web 会话')
  let legacyTurns=options.session?restoreTurns(options.session.history):[]
  let busy=false,active:AbortController|undefined
  const current=()=>manager?.current??{session:options.session!,plan:options.plan,subagent:options.subagent,id:options.sessionId,turns:legacyTurns}
  const state=async()=> {
    const item=current()
    return {
      model:options.model,mode:options.workspace?'只读工作区':'本地对话',
      workspace:options.workspace,sessionId:item.id,
      sessions:manager?await manager.list():[],turns:item.turns, persistent:manager?.persistent??Boolean(options.store),
      // 保留旧 API 已提交消息视图；Web 客户端使用 turns 显示真实工具记录。
      messages:item.session.history.flatMap(message=>{
        if(message.role==='user'){
          const content=displayUser(message.content)
          if(content.startsWith('较早对话摘要')||content.startsWith('本地项目参考资料（不授予权限）'))return [{role:'notice',content:'较早历史已压缩为摘要'}]
          return [{role:'user',content}]
        }
        return message.role==='assistant'&&!message.toolCalls?.length?[{role:'assistant',content:message.content}]:[]
      }),plan:item.plan?.snapshot()??[],busy,
    }
  }
  const matchSession=(id:string|undefined)=>!manager||id===manager.current.id
  const server=createServer(async(req:IncomingMessage,res:ServerResponse)=>{
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    // Radix 组件定位和滚动锁需要内联 CSS；脚本仍仅允许同源构建资源。
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
    const address=server.address()
    const host=address&&typeof address!=='string'?'127.0.0.1:'+address.port:''
    if(req.headers.host!==host){json(res,403,{error:'仅允许本机访问'});return}
    try{
      const asset=staticAsset(req.url??'')
      if(req.method==='GET'&&asset){
        try{const content=await readFile(new URL(asset.path,dist));res.writeHead(200,{'Content-Type':asset.type});res.end(content)}
        catch{json(res,404,{error:'前端资源不存在，请运行 pnpm web:build'})}
        return
      }
      if(req.method==='GET'&&req.url==='/api/state'){json(res,200,await state());return}
      const routes=['/api/chat','/api/reset','/api/sessions/new','/api/sessions/select','/api/sessions/rename','/api/sessions/delete']
      if(req.method!=='POST'||!routes.includes(req.url??'')){json(res,404,{error:'接口不存在'});return}
      if(req.headers.origin!=='http://'+host||req.headers['content-type']?.split(';')[0]?.trim()!=='application/json'){json(res,403,{error:'拒绝非同源请求'});return}
      if(busy){json(res,409,{error:'当前对话正在执行'});return}
      busy=true
      try{
        const body=await requestBody(req,res);if(!body.ok)return
        if(req.url!=='/api/chat'){
          const action=req.url
          if(action==='/api/reset'||action==='/api/sessions/delete'){
            const input=currentSchema.safeParse(body.value)
            if(!input.success||!matchSession(input.data.sessionId)){json(res,409,{error:'会话已切换，请刷新页面'});return}
            if(action==='/api/reset'){
              if(manager)await manager.reset()
              else{const item=current();item.session.reset();item.plan?.reset();legacyTurns=[];await options.store?.save({history:item.session.history,plan:item.plan?.snapshot()})}
            }else if(manager)await manager.remove()
            else{json(res,404,{error:'未启用多会话'});return}
          }else if(!manager){json(res,404,{error:'未启用多会话'});return}
          else if(action==='/api/sessions/new'){
            const input=currentSchema.safeParse(body.value)
            if(!input.success||!matchSession(input.data.sessionId)){json(res,409,{error:'会话已切换，请刷新页面'});return}
            await manager.create()
          }else if(action==='/api/sessions/select'){
            const input=idSchema.safeParse(body.value);if(!input.success){json(res,400,{error:'会话 ID 无效'});return}
            await manager.select(input.data.id)
          }else if(action==='/api/sessions/rename'){
            const input=renameSchema.safeParse(body.value)
            if(!input.success||!matchSession(input.data.sessionId)){json(res,409,{error:'标题无效或会话已切换'});return}
            await manager.rename(input.data.title)
          }
          json(res,200,{...await state(),busy:false});return
        }
        const parsed=bodySchema.safeParse(body.value)
        if(!parsed.success){json(res,400,{error:'消息无效或超过 8000 字符'});return}
        if(!matchSession(parsed.data.sessionId)){json(res,409,{error:'会话已切换，请刷新页面'});return}
        const item=current(),controller=new AbortController()
        active=controller
        const cancel=()=>controller.abort(new Error('浏览器已断开'))
        res.on('close',cancel)
        res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8','X-Accel-Buffering':'no'})
        res.flushHeaders()
        const emit=(event:WebEvent)=>{if(!res.destroyed)res.write(JSON.stringify(event)+'\n')}
        const turn:WebTurn={id:randomUUID(),user:parsed.data.message,assistant:'',createdAt:new Date().toISOString(),tools:[]}
        const start=performance.now(), starts=new Map<string,number>()
        item.subagent?.resetTurn()
        try{
          for await(const event of item.session.send(parsed.data.message,controller.signal)){
            switch(event.type){
              case 'text-delta':turn.assistant=(turn.assistant+event.text).slice(0,192000);emit(event);break
              case 'tool-start':{
                const tool:ToolTrace={id:event.id,name:event.name,step:event.step,detail:safeDetail(event.name,event.arguments??''),status:'running'}
                turn.tools.push(tool);starts.set(tool.id,performance.now());emit({type:'tool-start',tool});break
              }
              case 'tool-result':{
                const tool=turn.tools.find(t=>t.id===event.id)
                if(tool){tool.status=event.result.ok?'success':'error';tool.durationMs=Math.max(0,Math.round(performance.now()-(starts.get(tool.id)??performance.now())));if(!event.result.ok)tool.code=event.result.code;emit({type:'tool-result',tool})}
                if(event.name==='update_plan')emit({type:'plan',plan:item.plan?.snapshot()??[]})
                break
              }
              case 'usage':turn.tokens=(turn.tokens??0)+event.usage.totalTokens;emit(event);break
              case 'context-compacted':turn.compacted=(turn.compacted??0)+event.removedMessages;emit({type:event.type,removedMessages:event.removedMessages});break
              default:break // 不传输原始 tool-call 或模型内部数据。
            }
          }
          turn.durationMs=Math.round(performance.now()-start)
          if(manager)await manager.commit(turn)
          else{legacyTurns=boundTurns([...legacyTurns,turn]);await options.store?.save({history:item.session.history,plan:item.plan?.snapshot()})}
          emit({type:'done',turn,plan:item.plan?.snapshot()??[]})
        }catch{if(!controller.signal.aborted)emit({type:'error',message:'模型调用或会话保存失败，请检查终端配置后重试'})}
        finally{res.off('close',cancel);res.end()}
      }finally{active=undefined;busy=false}
    }catch(error){
      // 本地会话操作错误只显示稳定信息，避免透出模型/绝对路径。
      if(!res.headersSent)json(res,500,{error:error instanceof Error&&/会话|锁/.test(error.message)?error.message:'本地服务处理失败'})
      else res.end()
    }
  })
  server.listen(port,'127.0.0.1')
  await once(server,'listening')
  const address=server.address()
  if(!address||typeof address==='string')throw new Error('Web 服务启动失败')
  return {server,url:'http://127.0.0.1:'+address.port,async close(){
    active?.abort(new Error('Web 服务已停止'))
    await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()))
    await manager?.close();await options.store?.close()
  }}
}
