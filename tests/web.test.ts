import { describe,it,expect } from 'vitest'
import { mkdtemp,rm,readFile,writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ChatSession } from '../src/core/session.ts'
import { PlanStore } from '../src/advanced/plan.ts'
import { collectResponse,type ModelProvider } from '../src/models/provider.ts'
import { createBuiltinRegistry } from '../src/tools/builtin.ts'
import { WebSessionManager,safeDetail } from '../src/web/sessions.ts'
import { startWebServer } from '../src/web/server.ts'
import { SessionStore } from '../src/production/store.ts'

const provider:ModelProvider={
  generate(req){return collectResponse(this.stream(req))},
  async *stream(request){
    if(request.messages.at(-1)?.role==='user'){
      yield {type:'tool-call',call:{id:'c1',name:'calculator',arguments:'{"operation":"multiply","a":27,"b":34}'}}
      yield {type:'finish',reason:'tool_calls'}
    }else{
      yield {type:'text-delta',text:'计算结果 918'}
      yield {type:'finish',reason:'stop'}
    }
  },
}
function factory(){
  const registry=createBuiltinRegistry(),plan=new PlanStore()
  plan.register(registry)
  return {session:new ChatSession(provider,'只读',{registry}),plan}
}
async function post(url:string,path:string,body:unknown){return fetch(url+path,{method:'POST',headers:{Origin:url,'Content-Type':'application/json'},body:JSON.stringify(body)})}
const getState=async(url:string)=>(await fetch(url+'/api/state')).json()

describe('Web 多会话和真实运行事件',()=>{
  it('创建、调用工具、切换、重命名、重新启动恢复及删除均保存真实状态',async()=>{
    const dir=await mkdtemp(join(tmpdir(),'mini-agent-web-'))
    let app:Awaited<ReturnType<typeof startWebServer>>|undefined
    try{
      const manager=await WebSessionManager.start(dir,'web-scope',factory,'web-first')
      app=await startWebServer({manager,model:'mock'},0)
      const url=app.url
      let state=await getState(url)
      expect(state.sessions).toHaveLength(1)
      const first=state.sessionId
      const answer=await post(url,'/api/chat',{sessionId:first,message:'计算 27 × 34'})
      const events=(await answer.text()).trim().split('\n').map(line=>JSON.parse(line))
      expect(events.find(e=>e.type==='tool-start')).toEqual({type:'tool-start',tool:{id:'c1',name:'calculator',step:1,detail:'multiply',status:'running'}})
      expect(events.find(e=>e.type==='tool-result')).toMatchObject({tool:{id:'c1',name:'calculator',status:'success',durationMs:expect.any(Number)}})
      expect(JSON.stringify(events)).not.toContain('"arguments"')
      expect(JSON.stringify(events)).not.toContain('"result"')
      expect(events.at(-1)).toMatchObject({type:'done',turn:{assistant:'计算结果 918',tools:[{id:'c1'}]}})
      state=await getState(url)
      expect(state.turns).toHaveLength(1)
      expect(state.sessions[0].title).toContain('计算')
      const second=(await (await post(url,'/api/sessions/new',{sessionId:first})).json()).sessionId
      expect(second).not.toBe(first)
      expect((await getState(url)).turns).toEqual([])
      expect((await post(url,'/api/chat',{sessionId:first,message:'过期页面'})).status).toBe(409)
      expect((await post(url,'/api/sessions/rename',{sessionId:second,title:'我的第二会话'})).status).toBe(200)
      expect((await post(url,'/api/sessions/select',{id:first})).status).toBe(200)
      expect((await getState(url)).turns[0].tools[0].status).toBe('success')
      await app.close();app=undefined
      const reopened=await WebSessionManager.start(dir,'web-scope',factory,first)
      app=await startWebServer({manager:reopened,model:'mock'},0)
      state=await getState(app.url)
      expect(state.turns[0].assistant).toBe('计算结果 918')
      expect(state.sessions.map((s:{title:string})=>s.title)).toContain('我的第二会话')
      expect((await post(app.url,'/api/sessions/delete',{sessionId:first})).status).toBe(200)
      expect(await readFile(join(dir,second+'.json'),'utf8')).toContain('我的第二会话')
      await expect(readFile(join(dir,first+'.json'))).rejects.toMatchObject({code:'ENOENT'})
      expect((await getState(app.url)).sessionId).toBe(second)
    }finally{await app?.close();await rm(dir,{recursive:true,force:true})}
  })

  it('隔离其他 scope，拒绝未经选择的会话，兼容旧格式',async()=>{
    const dir=await mkdtemp(join(tmpdir(),'mini-agent-web-old-'))
    let manager:WebSessionManager|undefined
    try{
      const legacy=await SessionStore.open(dir,'old-web','same')
      await legacy.save({history:[{role:'system',content:'只读'},{role:'user',content:'旧任务'},{role:'assistant',content:'旧回答'}]})
      await legacy.close()
      const cli=await SessionStore.open(dir,'cli-private','different')
      await cli.save({history:[{role:'user',content:'不应列出'},{role:'assistant',content:'回答'}]});await cli.close()
      manager=await WebSessionManager.start(dir,'same',factory,'old-web')
      expect(manager.current.turns[0]?.assistant).toBe('旧回答')
      expect((await manager.list()).map(s=>s.id)).toEqual(['old-web'])
      await expect(manager.select('cli-private')).rejects.toThrow('其他运行配置')
    }finally{await manager?.close();await rm(dir,{recursive:true,force:true})}
  })

  it('临时会话不落盘且工具摘要不传输文本、绝对路径或敏感文件',async()=>{
    const dir=await mkdtemp(join(tmpdir(),'mini-agent-web-temp-'))
    const manager=await WebSessionManager.start(dir,'temporary',factory,undefined,false)
    try{
      const first=manager.current.id;await manager.create();await manager.select(first)
      expect(await readFile(join(dir,first+'.json')).catch(error=>error.code)).toBe('ENOENT')
      expect(safeDetail('read_file','{"path":"src/core/loop.ts"}')).toBe('src/core/loop.ts')
      for(const path of ['/tmp/test','../secret','.env','.mini-agent-sessions/x.json','C:\\Users\\x'])expect(safeDetail('read_file',JSON.stringify({path}))).toBeUndefined()
      expect(safeDetail('delegate_task','{"role":"review","task":"private"}')).toBe('review')
    }finally{await manager.close();await rm(dir,{recursive:true,force:true})}
  })

  it('拒绝其他 Origin 及任意静态文件路径',async()=>{
    const app=await startWebServer({session:factory().session,model:'mock'},0)
    try{
      expect((await fetch(app.url+'/api/sessions/delete',{method:'POST',headers:{Origin:'https://example.com','Content-Type':'application/json'},body:'{}'})).status).toBe(403)
      expect((await fetch(app.url+'/.env')).status).toBe(404)
      expect((await fetch(app.url+'/assets/..%2F..%2F.env')).status).toBe(404)
    }finally{await app.close()}
  })
})

it('停止流式请求后不保存未完成轮次，后续请求可以继续',async()=>{
  let calls=0
  const slow:ModelProvider={
    generate(req){return collectResponse(this.stream(req))},
    async *stream(request){
      calls++
      yield {type:'text-delta',text:'开始'}
      if(calls===1)await new Promise<void>((resolve,reject)=>{
        if(request.signal?.aborted){reject(request.signal.reason);return}
        request.signal?.addEventListener('abort',()=>reject(request.signal?.reason),{once:true})
      })
      yield {type:'finish',reason:'stop'}
    },
  }
  const session=new ChatSession(slow,'只读')
  const app=await startWebServer({session,model:'mock'},0)
  try{
    const ac=new AbortController()
    const response=await fetch(app.url+'/api/chat',{method:'POST',headers:{Origin:app.url,'Content-Type':'application/json'},body:'{"message":"取消"}',signal:ac.signal})
    const reader=response.body!.getReader()
    await reader.read()
    ac.abort();await reader.cancel().catch(()=>{})
    for(let i=0;i<50&&(await getState(app.url)).busy;i++)await new Promise(resolve=>setTimeout(resolve,20))
    expect((await getState(app.url)).turns).toEqual([])
    const next=await post(app.url,'/api/chat',{message:'继续'})
    expect((await next.text())).toContain('"type":"done"')
    expect((await getState(app.url)).turns).toHaveLength(1)
  }finally{await app.close()}
},10000)
