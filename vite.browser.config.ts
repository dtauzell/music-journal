import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
export default defineConfig({ plugins:[vue(),tailwindcss()],server:{fs:{deny:['.env','.env.*','**/.git/**','*.{crt,pem}','**/.dev.vars*','**/private/**','**/imports/**','**/.wrangler/**']},host:'127.0.0.1',port:5174,strictPort:true,proxy:{'/api':'http://127.0.0.1:8790','/auth':'http://127.0.0.1:8790'}} })
