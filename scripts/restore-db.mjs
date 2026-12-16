#!/usr/bin/env node
import {
  appendFileSync,
  closeSync,
  createReadStream,
  createWriteStream,
  mkdtempSync,
  openSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'
import { pipeline } from 'node:stream/promises'
import {
  assertWranglerSuccess,
  backupDirectory,
  createBackup,
  database,
  formatSize,
  queryJson,
  runWrangler,
  timestamp,
} from './lib/d1.mjs'

const usage = `Usage: node scripts/restore-db.mjs --local|--remote <backup.sql> [--yes]

Replace the D1 database with an SQL dump created by npm run backup.

Options:
  --local            Restore the local Wrangler database
  --remote           Restore the deployed Cloudflare D1 database
  -y, --yes          Skip the confirmation prompt
  -h, --help         Show this help

Before replacing the database, the current schema and data are saved to
~/Music/MusicJournalBackups/${database}-<local|remote>-pre-restore-<UTC timestamp>.sql.
The restore is applied as one atomic import.

Remote restores use the current Wrangler login or CLOUDFLARE_API_TOKEN.
`

const SCHEMA_SQL = `SELECT type, name, tbl_name, sql
FROM sqlite_master
WHERE type IN ('table', 'view', 'trigger', 'index')
  AND name NOT LIKE 'sqlite_%'
  AND name NOT LIKE '_cf_%'
  AND sql IS NOT NULL
ORDER BY type, name`

const FOREIGN_KEYS_SQL = `SELECT m.name AS child, f."table" AS parent
FROM sqlite_master m
JOIN pragma_foreign_key_list(m.name) f
WHERE m.type = 'table'
  AND m.name NOT LIKE 'sqlite_%'
  AND m.name NOT LIKE '_cf_%'`

class UsageError extends Error {}

function parseArgs(args) {
  let target = null
  let backup = null
  let yes = false
  for (const arg of args) {
    if (arg === '--local' || arg === '--remote') {
      if (target) throw new UsageError('Choose exactly one of --local or --remote.')
      target = arg.slice(2)
    } else if (arg === '--yes' || arg === '-y') {
      yes = true
    } else if (arg.startsWith('-')) {
      throw new UsageError(`Unknown argument: ${arg}`)
    } else {
      if (backup) throw new UsageError('Specify exactly one backup file.')
      backup = arg
    }
  }
  if (!target) throw new UsageError('Choose exactly one of --local or --remote.')
  if (!backup) throw new UsageError('Specify a backup SQL file to restore.')
  return { target, backup, yes }
}

function inspectBackup(backupPath) {
  let info
  try {
    info = statSync(backupPath)
  } catch (error) {
    throw new Error(`Cannot read backup file ${backupPath}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!info.isFile()) throw new Error(`Backup path is not a regular file: ${backupPath}`)
  if (info.size === 0) throw new Error(`Backup file is empty: ${backupPath}`)
  const fd = openSync(backupPath, 'r')
  try {
    const chunk = Buffer.alloc(64 * 1024)
    const length = readSync(fd, chunk, 0, chunk.length, 0)
    if (chunk.toString('utf8', 0, Math.min(length, 16)).startsWith('SQLite format 3')) {
      throw new Error('Backup must be an SQL dump created by npm run backup, not a SQLite database file.')
    }
    const start = chunk.toString('utf8', 0, length).replace(/^\uFEFF/, '')
    const sqlStart = /^\s*(?:(?:--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)\s*)*(?:PRAGMA|BEGIN|CREATE|DROP|ALTER|INSERT|REPLACE|DELETE|UPDATE)\b/i
    if (!sqlStart.test(start)) {
      throw new Error(`Backup does not look like an SQL dump created by npm run backup: ${backupPath}`)
    }
  } finally {
    closeSync(fd)
  }
  return info.size
}

async function confirmRestore({ target, backupPath, yes }) {
  if (yes) return
  if (!stdin.isTTY) {
    throw new UsageError('Restore confirmation requires an interactive terminal; pass --yes to proceed non-interactively.')
  }
  const destination = target === 'remote' ? 'REMOTE Cloudflare D1' : 'LOCAL Wrangler'
  const rl = createInterface({ input: stdin, output: stdout })
  let answer
  try {
    answer = await rl.question(
      `\nRestore ${backupPath}\ninto the ${destination} database "${database}"?\nThis replaces all current tables and data. Type "restore" to continue: `,
    )
  } catch {
    throw new Error('Restore cancelled.')
  } finally {
    rl.close()
  }
  if (answer.trim().toLowerCase() !== 'restore') throw new Error('Restore cancelled.')
}

function quoteIdentifier(name) {
  return `"${String(name).replaceAll('"', '""')}"`
}

function buildResetSql(objects, foreignKeys) {
  const triggers = objects.filter((object) => object.type === 'trigger').map((object) => object.name)
  const views = objects.filter((object) => object.type === 'view').map((object) => object.name)
  const tables = objects.filter((object) => object.type === 'table').map((object) => object.name)
  const tableSet = new Set(tables)
  const childrenOf = new Map()
  for (const { child, parent } of foreignKeys) {
    if (!tableSet.has(child) || !tableSet.has(parent) || child === parent) continue
    if (!childrenOf.has(parent)) childrenOf.set(parent, new Set())
    childrenOf.get(parent).add(child)
  }

  // Drop children before parents. PRAGMA defer_foreign_keys also covers cycles and self-references.
  const visited = new Set()
  const dropOrder = []
  function visit(table) {
    if (visited.has(table)) return
    visited.add(table)
    for (const child of childrenOf.get(table) || []) visit(child)
    dropOrder.push(table)
  }
  for (const table of tables) visit(table)

  const statements = ['PRAGMA defer_foreign_keys=TRUE;']
  for (const name of triggers) statements.push(`DROP TRIGGER IF EXISTS ${quoteIdentifier(name)};`)
  for (const name of views) statements.push(`DROP VIEW IF EXISTS ${quoteIdentifier(name)};`)
  for (const name of dropOrder) statements.push(`DROP TABLE IF EXISTS ${quoteIdentifier(name)};`)
  return `${statements.join('\n')}\n`
}

async function main() {
  const { target, backup, yes } = parseArgs(process.argv.slice(2))
  const backupPath = resolve(process.cwd(), backup)
  const backupSize = inspectBackup(backupPath)
  await confirmRestore({ target, backupPath, yes })

  const objects = queryJson(target, SCHEMA_SQL)
  const foreignKeys = objects.some((object) => object.type === 'table') ? queryJson(target, FOREIGN_KEYS_SQL) : []
  const resetSql = buildResetSql(objects, foreignKeys)

  let safetyPath = null
  if (objects.length > 0) {
    safetyPath = join(backupDirectory, `${database}-${target}-pre-restore-${timestamp()}.sql`)
    const { size } = createBackup(target, safetyPath)
    console.log(`Saved pre-restore ${target} backup to ${safetyPath} (${formatSize(size)}, mode 0600).`)
  }

  process.umask(0o077)
  const tempDir = mkdtempSync(join(tmpdir(), 'music-journal-restore-'))
  try {
    const restorePath = join(tempDir, 'restore.sql')
    writeFileSync(restorePath, resetSql, { mode: 0o600, flag: 'wx' })
    await pipeline(createReadStream(backupPath), createWriteStream(restorePath, { flags: 'a', mode: 0o600 }))
    appendFileSync(restorePath, '\n')

    console.log(`Restoring ${backupPath} into ${target} D1 database "${database}"...`)
    if (target === 'remote') console.log('Cloudflare may make the database unavailable for queries while the restore runs.')
    const run = runWrangler(['d1', 'execute', database, `--${target}`, '--file', restorePath, '--yes'])
    assertWranglerSuccess(run, 'd1 execute --file')
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }

  console.log(`Restored ${target} database "${database}" from backup (${formatSize(backupSize)}).`)
  if (safetyPath) console.log(`Previous database saved to ${safetyPath}.`)
  console.log('Password hashes in the backup require the same AUTH_PEPPER that was configured when it was created.')
}

try {
  if (process.argv.slice(2).includes('--help') || process.argv.slice(2).includes('-h')) {
    console.log(usage)
  } else {
    await main()
  }
} catch (error) {
  if (error instanceof UsageError) {
    console.error(`Error: ${error.message}\n\n${usage}`)
    process.exitCode = 2
  } else {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
