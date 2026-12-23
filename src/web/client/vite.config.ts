import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath } from 'node:url'
const path = (value: string) => fileURLToPath(new URL(value,import.meta.url))
export default defineConfig({
  root: path('./'), plugins:[react(),tailwindcss()],
  resolve:{alias:{'@':path('./src')}},
  build:{outDir:path('../../../.mini-agent-web-dist'),emptyOutDir:true},
  server:{host:'127.0.0.1',port:5173,strictPort:true,proxy:{
    '/api': {target:'http://127.0.0.1:3000',changeOrigin:true,configure(proxy){
      proxy.on('proxyReq',(outgoing,req)=>{
        // 只允许明确的本地 Vite 开发源转发同源 POST，其他来源仍会被 Node 拒绝。
        if(req.headers.origin==='http://127.0.0.1:5173')outgoing.setHeader('origin','http://127.0.0.1:3000')
      })
    }}
  }}
})
