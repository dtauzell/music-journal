import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { basename, dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'

export const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const backupDirectory = join(homedir(), 'Music', 'MusicJournalBackups')
export const database = 'music-journal'

export function timestamp() {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
  return stamp
}

export function redactSecrets(text) {
  return text
    .replace(/(valid for one hour:\s*)\S+/gi, '$1[redacted presigned URL]')
    .replace(/https?:\/\/[^\s]*(?:X-Amz-Signature|X-Amz-Credential|Signature=)[^\s]*/gi, '[redacted presigned URL]')
}

export function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`
  return `${(bytes / 1024 ** 3).toFixed(1)} GiB`
}

export function runWrangler(args) {
  const run = spawnSync('npx', ['wrangler', ...args], {
    cwd: projectRoot,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
  })
  if (run.error) throw run.error
  return run
}

export function assertWranglerSuccess(run, action) {
  if (run.status === 0) return
  const details = redactSecrets(`${run.stdout || ''}${run.stderr || ''}`).trim()
  if (details) console.error(details)
  throw new Error(`Wrangler ${action} failed${run.signal ? ` (signal ${run.signal})` : ''}.`)
}

export function queryJson(target, sql) {
  const run = runWrangler(['d1', 'execute', database, `--${target}`, '--json', '--command', sql])
  assertWranglerSuccess(run, 'd1 execute')
  let parsed
  try {
    parsed = JSON.parse(run.stdout)
  } catch {
    throw new Error('Wrangler returned an unexpected response while querying the database.')
  }
  return parsed.flatMap((entry) => entry.results || [])
}

export function createBackup(target, outputPath) {
  if (existsSync(outputPath)) throw new Error(`Refusing to overwrite existing file: ${outputPath}`)

  // Wrangler writes the dump directly; keep it private from the moment it exists.
  process.umask(0o077)
  mkdirSync(dirname(outputPath), { recursive: true, mode: 0o700 })

  let tempPath = join(dirname(outputPath), `.${basename(outputPath)}.${process.pid}.${randomBytes(4).toString('hex')}.part`)
  try {
    console.log(`Exporting ${target} D1 database "${database}"...`)
    if (target === 'remote') console.log('Cloudflare may make the database unavailable for queries while the export runs.')
    const run = runWrangler(['d1', 'export', database, `--${target}`, '--skip-confirmation', '--output', tempPath])
    assertWranglerSuccess(run, 'd1 export')
    if (!existsSync(tempPath)) throw new Error('Wrangler reported success but did not write a backup file.')
    const { size } = statSync(tempPath)
    if (size === 0) throw new Error('Wrangler wrote an empty backup file.')
    chmodSync(tempPath, 0o600)
    if (existsSync(outputPath)) throw new Error(`Refusing to overwrite existing file: ${outputPath}`)
    renameSync(tempPath, outputPath)
    tempPath = null
    return { path: outputPath, size }
  } finally {
    if (tempPath) rmSync(tempPath, { force: true })
  }
}
