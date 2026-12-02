import { mkdirSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
const email = process.argv[2]?.trim().toLowerCase()
if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { console.error('Usage: node scripts/bootstrap-admin.mjs owner@gmail.com'); process.exit(1) }
const quote = s => `'${s.replaceAll("'", "''")}'`
const stamp = new Date().toISOString()
mkdirSync('private',{recursive:true})
writeFileSync('private/bootstrap-admin.sql',`-- Run once after applying migrations. Existing accounts are unchanged.\nINSERT INTO authorized_accounts (id,email,role,created_at,updated_at) VALUES (${quote(randomUUID())},${quote(email)},'admin',${quote(stamp)},${quote(stamp)}) ON CONFLICT(email) DO NOTHING;\n`,{mode:0o600})
console.log('Created private/bootstrap-admin.sql. See README.md before applying to your database.')
