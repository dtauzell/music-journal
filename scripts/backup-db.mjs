#!/usr/bin/env node
import { existsSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { backupDirectory, createBackup, database, formatSize, projectRoot, timestamp } from './lib/d1.mjs'

const publicDirs = ['dist', 'public']

const usage = `Usage: node scripts/backup-db.mjs --local|--remote [--output <file>]

Download the D1 database as a restorable SQL dump containing its schema and data.

Options:
  --local            Export the local Wrangler database
  --remote           Export the deployed Cloudflare D1 database
  -o, --output FILE  Write the backup to FILE instead of ~/Music/MusicJournalBackups/
  -h, --help         Show this help

Default output:
  ~/Music/MusicJournalBackups/${database}-<local|remote>-<UTC timestamp>.sql

Remote backups use the current Wrangler login or CLOUDFLARE_API_TOKEN.
`

class UsageError extends Error {}

function parseArgs(args) {
  let target = null
  let output = null
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--local' || arg === '--remote') {
      if (target) throw new UsageError('Choose exactly one of --local or --remote.')
      target = arg.slice(2)
    } else if (arg === '--output' || arg === '-o') {
      const value = args[++i]
      if (!value || value.startsWith('--') || value === '-') throw new UsageError(`${arg} requires a file path.`)
      if (output !== null) throw new UsageError('Specify --output only once.')
      output = value
    } else if (arg.startsWith('--output=')) {
      const value = arg.slice('--output='.length)
      if (!value || value === '-') throw new UsageError('--output requires a file path.')
      if (output !== null) throw new UsageError('Specify --output only once.')
      output = value
    } else {
      throw new UsageError(`Unknown argument: ${arg}`)
    }
  }
  if (!target) throw new UsageError('Choose exactly one of --local or --remote.')
  return { target, output }
}

function main() {
  const { target, output } = parseArgs(process.argv.slice(2))
  const outputPath = output
    ? resolve(process.cwd(), output)
    : join(backupDirectory, `${database}-${target}-${timestamp()}.sql`)

  for (const dir of publicDirs) {
    const rel = relative(join(projectRoot, dir), outputPath)
    if (rel && !rel.startsWith('..') && !isAbsolute(rel)) {
      throw new Error(`Refusing to write a database backup inside ${dir}/; that directory is publicly served or deployed.`)
    }
  }
  if (existsSync(outputPath)) throw new Error(`Refusing to overwrite existing file: ${outputPath}`)

  const { size } = createBackup(target, outputPath)
  console.log(`Saved ${target} backup to ${outputPath} (${formatSize(size)}, mode 0600).`)
  console.log('The dump contains private journal data and password/token hashes. Store it securely and keep AUTH_PEPPER separately.')
}

try {
  if (process.argv.slice(2).includes('--help') || process.argv.slice(2).includes('-h')) {
    console.log(usage)
  } else {
    main()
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
