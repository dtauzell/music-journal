// Fast in-process API integration against real SQLite, no listening sockets.
// Set TEST_WORKER_RUNTIME=miniflare to run the same tests in Cloudflare workerd.
import { DatabaseSync } from 'node:sqlite'
import { Miniflare } from 'miniflare'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
class SQLiteStatement {
  constructor(private db:DatabaseSync,private sql:string,private args:unknown[]=[]){}
  bind(...args:unknown[]){return new SQLiteStatement(this.db,this.sql,args)}
  execute(){const s=this.db.prepare(this.sql);if(s.columns().length) return {success:true,results:s.all(...this.args as any[]),meta:{}};const result=s.run(...this.args as any[]);return {success:true,results:[],meta:{changes:Number(result.changes)}}}
  async first(column?:string){const row=this.db.prepare(this.sql).get(...this.args as any[]) as any;return column ? row?.[column] ?? null : row ?? null}
  async all(){return this.execute()}
  async run(){return this.execute()}
}
class SQLiteD1 {
  db=new DatabaseSync(':memory:')
  prepare(sql:string){return new SQLiteStatement(this.db,sql)}
  async exec(sql:string){this.db.exec(sql);return {count:0,duration:0}}
  async batch(statements:SQLiteStatement[]){this.db.exec('BEGIN');try{const result=statements.map(s=>s.execute());this.db.exec('COMMIT');return result}catch(e){this.db.exec('ROLLBACK');throw e}}
}
class InProcessRuntime {
  db=new SQLiteD1()
  originalFetch=globalThis.fetch
  constructor(private options:any){if(options.outboundService)globalThis.fetch=async(input:any,init?:any)=>options.outboundService(new Request(input,init))}
  async getD1Database(_name:string){return this.db}
  async dispatchFetch(url:string,options:RequestInit={}){
    const {default:app}=await import(pathToFileURL(resolve(this.options.scriptPath)).href)
    return app.fetch(new Request(url,options),{...this.options.bindings,DB:this.db},{waitUntil:()=>{},passThroughOnException:()=>{}})
  }
  async dispose(){globalThis.fetch=this.originalFetch;this.db.db.close()}
}
export const TestRuntime=process.env.TEST_WORKER_RUNTIME==='miniflare'?Miniflare:InProcessRuntime
