import { existsSync, writeFileSync, appendFileSync, mkdirSync, chmodSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
if (!existsSync('.dev.vars')) writeFileSync('.dev.vars', 'DEV_AUTH="true"\nAPP_ORIGIN="http://127.0.0.1:5173"\n', {mode:0o600})
let vars=readFileSync('.dev.vars','utf8')
if (process.env.MJ_DEV_APP_ORIGIN) {
  if (/^APP_ORIGIN=/m.test(vars)) vars=vars.replace(/^APP_ORIGIN=.*$/m, `APP_ORIGIN="${process.env.MJ_DEV_APP_ORIGIN}"`)
  else vars+=`\nAPP_ORIGIN="${process.env.MJ_DEV_APP_ORIGIN}"\n`
  writeFileSync('.dev.vars', vars, {mode:0o600})
}
if (!/^AUTH_PEPPER=/m.test(vars)) appendFileSync('.dev.vars',`AUTH_PEPPER="${randomBytes(32).toString('hex')}"\n`)
chmodSync('.dev.vars',0o600)
// Wrangler expects the asset directory even when Vite serves the frontend.
mkdirSync('dist', {recursive:true})
if (!existsSync('dist/index.html')) writeFileSync('dist/index.html','<!doctype html><p>Run npm run dev to open Music Journal.</p>')
const result = spawnSync('npx',['wrangler','d1','migrations','apply','music-journal','--local'], {stdio:'inherit',env:{...process.env,WRANGLER_SEND_METRICS:'false',WRANGLER_LOG_PATH:'.wrangler/logs/'}})
if(result.status) process.exit(result.status)
console.log(`\nLocal database ready. The dev command starts the API and frontend together.\nOpen ${process.env.MJ_DEV_APP_ORIGIN || 'http://127.0.0.1:5173'} and choose Open local journal.\n`)
