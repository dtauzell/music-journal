import { beforeAll,afterAll,it,expect } from 'vitest'
import { TestRuntime as Miniflare } from './runtime'
import { readFileSync, readdirSync } from 'node:fs'
import { generateKeyPair,exportJWK,SignJWT } from 'jose'
let mf:InstanceType<typeof Miniflare>,db:any,keys:Awaited<ReturnType<typeof generateKeyPair>>,publicKey:Record<string,unknown>
let claims:Record<string,unknown>={},subject='google-user-1',email='allowed@example.com',nonce='',seenVerifier=''
const origin='https://journal.example'
async function signedToken(){ return new SignJWT({email,email_verified:true,hd:'example.com',nonce,...claims}).setProtectedHeader({alg:'RS256',kid:'test-key'}).setSubject(subject).setIssuer('https://accounts.google.com').setAudience('test-client').setIssuedAt().setExpirationTime('5m').sign(keys.privateKey) }
beforeAll(async()=>{
  keys=await generateKeyPair('RS256');publicKey={...await exportJWK(keys.publicKey),kid:'test-key',alg:'RS256',use:'sig'}
  mf=new Miniflare({modules:true,scriptPath:'.test/worker.js',compatibilityDate:'2025-11-25',d1Databases:['DB'],bindings:{APP_ORIGIN:origin,GOOGLE_CLIENT_ID:'test-client',GOOGLE_CLIENT_SECRET:'test-secret'},outboundService:async request=>{
    if(request.url.startsWith('https://www.googleapis.com/oauth2/v3/certs')) return new Response(JSON.stringify({keys:[publicKey]}),{headers:{'Content-Type':'application/json','Cache-Control':'max-age=3600'}})
    if(request.url==='https://oauth2.googleapis.com/token') {const form=await request.formData();seenVerifier=String(form.get('code_verifier'));return new Response(JSON.stringify({id_token:await signedToken()}),{headers:{'Content-Type':'application/json'}})}
    return new Response('Unexpected provider request',{status:500})
  }})
  db=await mf.getD1Database('DB');for (const file of readdirSync('migrations').filter(name=>name.endsWith('.sql')).sort()) await db.exec(readFileSync('migrations/'+file,'utf8').replaceAll('\n',' '))
  await db.prepare("INSERT INTO authorized_accounts(id,email,role,created_at,updated_at) VALUES('user','allowed@example.com','admin',?,?)").bind(new Date().toISOString(),new Date().toISOString()).run()
})
afterAll(async()=>mf?.dispose())
async function start(){
  const r=await mf.dispatchFetch(origin+'/auth/google',{redirect:'manual'});expect(r.status).toBe(302)
  const url=new URL(r.headers.get('Location')!);nonce=url.searchParams.get('nonce')!;expect(url.searchParams.get('code_challenge_method')).toBe('S256')
  const cookie=r.headers.get('Set-Cookie')!.split(';')[0],state=url.searchParams.get('state')!
  return {cookie,state,url}
}
async function finish(state:string,cookie:string){return mf.dispatchFetch(origin+`/auth/callback?state=${state}&code=test-code`,{redirect:'manual',headers:{Cookie:cookie}})}
it('verifies a signed identity, binds the subject, and issues a secure host-only session',async()=>{
  const {state,cookie,url}=await start();const r=await finish(state,cookie);expect(r.status).toBe(302);expect(r.headers.get('Location')).toBe('/')
  const setCookie=r.headers.get('Set-Cookie')!;expect(setCookie).toContain('__Host-mj_session=');expect(setCookie).toContain('Secure');expect(setCookie).toContain('HttpOnly');expect(setCookie).toContain('SameSite=Lax');expect(setCookie).not.toContain('Domain=')
  const account=await db.prepare("SELECT google_subject FROM authorized_accounts WHERE id='user'").first() as any;expect(account.google_subject).toBe(subject)
  const challenge=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(seenVerifier))).toString('base64url');expect(challenge).toBe(url.searchParams.get('code_challenge'))
  const replay=await finish(state,cookie);expect(replay.headers.get('Location')).toContain('auth_error=')
})
it('rejects an unverified email even with a correctly signed token',async()=>{
  claims={email_verified:false};const s=await start();const r=await finish(s.state,s.cookie);expect(r.headers.get('Location')).toContain('auth_error=');claims={}
})
it('rejects a valid token with the wrong nonce',async()=>{
  claims={nonce:'wrong'};const s=await start();const r=await finish(s.state,s.cookie);expect(r.headers.get('Location')).toContain('auth_error=');claims={}
})
it('rejects another Google subject attempting to reuse the bound email',async()=>{
  subject='attacker-subject';const s=await start();const r=await finish(s.state,s.cookie);expect(r.headers.get('Location')).toContain('not%20authorized');subject='google-user-1'
})
it('recognizes the bound Google subject after its email changes',async()=>{
  email='new-email@example.com';const s=await start();const r=await finish(s.state,s.cookie);expect(r.headers.get('Location')).toBe('/');email='allowed@example.com'
})
it('rejects disabled accounts and prevents OAuth cookie substitution',async()=>{
  // Seed a second admin so disabling the first is a valid administrative action.
  await db.prepare("INSERT INTO authorized_accounts(id,email,role,created_at,updated_at) VALUES('other','other@example.com','admin','2026-01-01','2026-01-01')").run()
  await db.prepare("UPDATE authorized_accounts SET enabled=0 WHERE id='user'").run()
  const s=await start();const forged=await finish(s.state,'__Host-mj_oauth=wrong');expect(forged.headers.get('Location')).toContain('Invalid')
  const r=await finish(s.state,s.cookie);expect(r.headers.get('Location')).toContain('not%20authorized')
})

it('requires administrator verification for first binding of an unmanaged email',async()=>{
  await db.prepare("INSERT INTO authorized_accounts(id,email,role,created_at,updated_at) VALUES('unmanaged','unmanaged@example.net','user','2026-01-01','2026-01-01')").run()
  email='unmanaged@example.net';subject='unmanaged-google';claims={hd:undefined}
  const attempt=await start();const response=await finish(attempt.state,attempt.cookie)
  expect(response.headers.get('Location')).toContain('administrator')
  expect((await db.prepare("SELECT google_subject FROM authorized_accounts WHERE id='unmanaged'").first() as any).google_subject).toBeNull()
  claims={};email='allowed@example.com';subject='google-user-1'
})

it('limits repeated anonymous sign-in initiation',async()=>{
  let response:Response | undefined
  for(let attempt=0;attempt<12;attempt++) response=await mf.dispatchFetch(origin+'/auth/google',{redirect:'manual',headers:{'CF-Connecting-IP':'192.0.2.111'}}) as Response
  expect(response!.status).toBe(429)
  expect(response!.headers.get('Retry-After')).toBe('60')
})
