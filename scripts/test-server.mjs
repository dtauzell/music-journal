import { mkdirSync, readFileSync } from 'node:fs'
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'
// Ephemeral, isolated D1. Never touches the development database.
mkdirSync('.test',{recursive:true})
await build({entryPoints:['worker/index.ts'],bundle:true,format:'esm',platform:'browser',outfile:'.test/browser-worker.js'})
const mf=new Miniflare({modules:true,scriptPath:'.test/browser-worker.js',compatibilityDate:'2025-11-25',host:'127.0.0.1',port:8790,d1Databases:['DB'],bindings:{APP_ORIGIN:'http://127.0.0.1:5174',DEV_AUTH:'true'}})
const db=await mf.getD1Database('DB')
await db.exec(readFileSync('migrations/0001_initial.sql','utf8').replaceAll('\n',' ')); await db.exec(readFileSync('migrations/0002_genre.sql','utf8'))
await mf.ready
console.log('Browser test API ready on port 8790')
async function stop(){await mf.dispose();process.exit(0)}
process.on('SIGINT',stop);process.on('SIGTERM',stop)
