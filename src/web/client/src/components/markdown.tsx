import { useRef,useState,type ReactNode } from 'react'
import { Check,Copy } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

function CodeBox({children}:{children:ReactNode}){
  const ref=useRef<HTMLPreElement>(null),[copied,setCopied]=useState(false)
  async function copy(){try{await navigator.clipboard.writeText(ref.current?.innerText??'');setCopied(true);setTimeout(()=>setCopied(false),1200)}catch{/* 本机剪贴板权限拒绝时保持原状 */}}
  return <div className="my-4 overflow-hidden rounded-xl border bg-muted/65"><div className="flex items-center justify-between border-b px-3 py-1.5 text-xs text-muted-foreground"><span>代码</span><button className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs hover:bg-accent" onClick={()=>void copy()} aria-label="复制代码">{copied?<Check className="size-3.5"/>:<Copy className="size-3.5"/>}{copied?'已复制':'复制'}</button></div><pre ref={ref} className="overflow-x-auto p-4 text-xs leading-7">{children}</pre></div>
}
export default function Markdown({content}:{content:string}){
  // 模型流只作为 Markdown 文本渲染，不执行 HTML，也不自动请求远程图片。
  return <div className="message-markdown"><ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={{pre:({children})=><CodeBox>{children}</CodeBox>,a:({children,href})=><a href={href} target="_blank" rel="noopener noreferrer">{children}</a>,img:({alt})=><span className="text-muted-foreground">[图片：{alt??'未展示'}]</span>}}>{content}</ReactMarkdown></div>
}
