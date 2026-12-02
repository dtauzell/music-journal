#!/usr/bin/env node
import { pbkdf2Sync, createHmac, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { stdin, stdout } from 'node:process'

const args=process.argv.slice(2)
const target=args.includes('--remote')?'--remote':args.includes('--local')?'--local':''
const roleIndex=args.indexOf('--role'), role=roleIndex>=0?args[roleIndex+1]:undefined
  const emailArg=args.find(v=>!v.startsWith('--') && (roleIndex<0 || v!==role))
if(!target || args.includes('--local')&&args.includes('--remote') || roleIndex>=0&&!role || role!==undefined&&role!=='admin' || !emailArg || emailArg.length>254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailArg)) {
  console.error('Usage: node scripts/manage-user.mjs --local|--remote [--role admin] email')
  process.exit(2)
}
const email=emailArg.trim().toLowerCase()
function readSecret(label) {
  if(!stdin.isTTY || !stdin.setRawMode) return Promise.reject(new Error('Run this command in an interactive terminal.'))
  return new Promise((resolve,reject)=>{
    stdout.write(label)
    let value=''
    stdin.setRawMode(true);stdin.resume()
    const done=(err)=>{stdin.off('data',onData);stdin.setRawMode(false);stdin.pause();stdout.write('\n');err?reject(err):resolve(value)}
    const onData=(buffer)=>{
      for(const char of buffer.toString('utf8')){
        if(char==='\u0003')return done(new Error('Cancelled.'))
        if(char==='\r'||char==='\n')return done()
        if(char==='\u007f'||char==='\b'){value=Array.from(value).slice(0,-1).join('');continue}
        if(char.charCodeAt(0)>=32)value+=char
      }
    }
    stdin.on('data',onData)
  })
}
function localPepper(){
  const content=readFileSync('.dev.vars','utf8'),match=content.match(/^AUTH_PEPPER=(?:"([^"]+)"|'([^']+)'|([^\s#]+))\s*$/m)
  return match?.[1]||match?.[2]||match?.[3]||''
}
try {
  const pepper=target==='--local'?localPepper():process.env.MUSIC_JOURNAL_AUTH_PEPPER||await readSecret('AUTH_PEPPER secret: ')
  if(pepper.length<32)throw new Error(target==='--local'?'AUTH_PEPPER is missing from .dev.vars. Run ./run-dev.sh once to initialize local settings.':'The AUTH_PEPPER secret must be at least 32 characters.')
  const password=await readSecret('New password (12 characters minimum): ')
  if(password.length<12||password.length>1024)throw new Error('Password must be 12–1024 characters.')
  const confirmation=await readSecret('Confirm password: ')
  if(password!==confirmation)throw new Error('Passwords do not match.')
  const salt=randomBytes(16),peppered=createHmac('sha256',pepper).update(password,'utf8').digest()
  const derived=pbkdf2Sync(peppered,salt,100000,32,'sha256')
  peppered.fill(0)
  const passwordHash=`pbkdf2-sha256$100000$${salt.toString('base64url')}$${derived.toString('base64url')}`
  derived.fill(0)
  const quote=s=>`'${s.replaceAll("'","''")}'`
  const roleSql=role?quote(role):"'user'"
  const stamp=new Date().toISOString()
  const sql=`INSERT INTO authorized_accounts(id,email,role,enabled,created_at,updated_at,password_hash) VALUES(${quote(randomBytes(16).toString('hex'))},${quote(email)},${roleSql},1,${quote(stamp)},${quote(stamp)},${quote(passwordHash)}) ON CONFLICT(email) DO UPDATE SET password_hash=excluded.password_hash,updated_at=excluded.updated_at; DELETE FROM sessions WHERE user_id=(SELECT id FROM authorized_accounts WHERE email=${quote(email)} COLLATE NOCASE);`
  const run=spawnSync('npx',['wrangler','d1','execute','music-journal',target,'--command',sql],{stdio:'inherit',env:{...process.env,WRANGLER_SEND_METRICS:'false'}})
  if(run.error)throw run.error
  if(run.status!==0)process.exit(run.status||1)
  console.log(`${target==='--remote'?'Remote':'Local'} password set for ${email}. Existing sessions were revoked; the account's role and enabled state were preserved.`)
} catch(error) {
  console.error(error instanceof Error?error.message:String(error))
  process.exitCode=1
}
