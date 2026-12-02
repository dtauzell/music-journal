import { existsSync, writeFileSync, mkdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
if (!existsSync('.dev.vars')) writeFileSync('.dev.vars', 'DEV_AUTH="true"\nAPP_ORIGIN="http://127.0.0.1:5173"\n', {mode:0o600})
// Wrangler expects the asset directory even when Vite serves the frontend.
mkdirSync('dist', {recursive:true})
if (!existsSync('dist/index.html')) writeFileSync('dist/index.html','<!doctype html><p>Run npm run dev to open Music Journal.</p>')
const result = spawnSync('npx',['wrangler','d1','migrations','apply','music-journal','--local'], {stdio:'inherit',env:{...process.env,WRANGLER_SEND_METRICS:'false',WRANGLER_LOG_PATH:'.wrangler/logs/'}})
if(result.status) process.exit(result.status)
console.log('\nLocal database ready. The dev command starts the API and frontend together.\nOpen http://127.0.0.1:5173 and choose Open local journal.\n')
