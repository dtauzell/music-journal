import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
export default defineConfig({ plugins: [vue(), tailwindcss()], server: { fs: { deny: ['.env', '.env.*', '**/.git/**', '*.{crt,pem}', '**/.dev.vars*', '**/private/**', '**/imports/**', '**/.wrangler/**'] }, proxy: { '/api': 'http://127.0.0.1:8787', '/auth': 'http://127.0.0.1:8787' } } })
