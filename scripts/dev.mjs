import { spawn } from 'node:child_process'
import { once } from 'node:events'
const env={...process.env,WRANGLER_SEND_METRICS:'false',WRANGLER_LOG_PATH:'.wrangler/logs/'}
const setup=spawn(process.execPath,['scripts/setup-local.mjs'],{stdio:'inherit',env})
const [setupCode]=await once(setup,'exit')
if(setupCode) process.exit(Number(setupCode))
const children=[spawn('npx',['wrangler','dev','--ip','127.0.0.1','--port','8787'],{stdio:'inherit',env}),spawn('npx',['vite','--host','127.0.0.1','--strictPort'],{stdio:'inherit',env})]
let stopping=false
function stop(code=0){if(stopping)return;stopping=true;for(const child of children)child.kill('SIGTERM');setTimeout(()=>process.exit(code),500).unref()}
for(const child of children){child.on('error',()=>stop(1));child.on('exit',code=>stop(code || 0))}
process.on('SIGINT',()=>stop());process.on('SIGTERM',()=>stop())
