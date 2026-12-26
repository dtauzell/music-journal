import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { networkInterfaces } from 'node:os'
const lan = process.env.MJ_DEV_LAN === '1'
const host = lan ? '0.0.0.0' : '127.0.0.1'
const lanIp = Object.values(networkInterfaces()).flat().find(item => item?.family === 'IPv4' && !item.internal)?.address
if (lan && !lanIp) { console.error('Could not find a LAN IPv4 address. Connect this computer to Wi-Fi or Ethernet and try again.'); process.exit(1) }
const appOrigin = `http://${lan ? lanIp : '127.0.0.1'}:5173`
const env={...process.env,MJ_DEV_APP_ORIGIN:appOrigin,WRANGLER_SEND_METRICS:'false',WRANGLER_LOG_PATH:'.wrangler/logs/'}
const setup=spawn(process.execPath,['scripts/setup-local.mjs'],{stdio:'inherit',env})
const [setupCode]=await once(setup,'exit')
if(setupCode) process.exit(Number(setupCode))
const children=[spawn('npx',['wrangler','dev','--ip',host,'--port','8787'],{stdio:'inherit',env}),spawn('npx',['vite','--host',host,'--strictPort'],{stdio:'inherit',env})]
let stopping=false
function stop(code=0){if(stopping)return;stopping=true;for(const child of children)child.kill('SIGTERM');setTimeout(()=>process.exit(code),500).unref()}
for(const child of children){child.on('error',()=>stop(1));child.on('exit',code=>stop(code || 0))}
process.on('SIGINT',()=>stop());process.on('SIGTERM',()=>stop())
