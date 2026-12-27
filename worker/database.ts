import type { Account } from './types'
import type { EntryInput, SavedEntry } from './entries'

export type EntryListOptions = {
  page: number
  query: string
  kind: string
  genre: string
  hearted: boolean
  sort: string
  includeMetadata: boolean
}

type RawOperation = { sql: string; params?: unknown[] }

export class Database {
  constructor(private readonly d1: D1Database) {}

  private async all<T = unknown>(sql: string, params: unknown[] = []): Promise<T[]> {
    const { results } = await this.d1.prepare(sql).bind(...params).all<T>()
    return results
  }

  private async one<T = unknown>(sql: string, params: unknown[] = []): Promise<T | null> {
    return await this.d1.prepare(sql).bind(...params).first<T>() ?? null
  }

  private async run(sql: string, params: unknown[] = []): Promise<void> {
    await this.d1.prepare(sql).bind(...params).run()
  }

  private async batch<T = unknown>(operations: RawOperation[]): Promise<T[][]> {
    const results = await this.d1.batch(
      operations.map(operation => this.d1.prepare(operation.sql).bind(...(operation.params ?? [])))
    )
    return results.map(result => result.results as T[])
  }

  entries() {
    return {
      list: (userId: string, options: EntryListOptions) => this.listEntries(userId, options),
      yearInMusic: (userId: string) => this.all("SELECT *, strftime('%Y', created_at) AS year FROM entries WHERE user_id=? AND kind='album' ORDER BY year DESC, NULLIF(TRIM(genre), '') COLLATE NOCASE ASC NULLS LAST, artist COLLATE NOCASE, title COLLATE NOCASE, id", [userId]),
      albumPicks: (userId: string) => this.all(`
        WITH albums AS (
          SELECT entries.*, CASE
            WHEN lower(trim(genre)) LIKE '%classical%' THEN 'Classical'
            WHEN lower(trim(genre)) LIKE '%jazz%' OR lower(trim(genre)) = 'bebop' THEN 'Jazz'
            WHEN lower(trim(genre)) LIKE '%rock%' OR lower(trim(genre)) LIKE '%metal%' OR lower(trim(genre)) LIKE '%blues%' OR lower(trim(genre)) = 'alternative' THEN 'Rock / Metal / Blues'
            WHEN lower(trim(genre)) LIKE '%pop%' THEN 'Pop'
            WHEN lower(trim(genre)) LIKE '%country%' OR lower(trim(genre)) = 'americana' THEN 'Country'
            WHEN lower(trim(genre)) LIKE '%folk%' THEN 'Folk'
            WHEN lower(trim(genre)) LIKE '%hip hop%' OR lower(trim(genre)) LIKE '%hip-hop%' OR lower(trim(genre)) = 'rap' THEN 'Hip-Hop / Rap'
            WHEN lower(trim(genre)) LIKE '%r&b%' OR lower(trim(genre)) LIKE '%soul%' THEN 'R&B / Soul'
            WHEN lower(trim(genre)) LIKE '%electronic%' OR lower(trim(genre)) IN ('house','techno','ambient','dance') THEN 'Electronic'
            ELSE coalesce(nullif(trim(genre), ''), 'Uncategorized')
          END AS genre_group
          FROM entries WHERE user_id=? AND kind='album'
        ), ranked AS (
          SELECT albums.*, row_number() OVER (PARTITION BY genre_group COLLATE NOCASE ORDER BY random()) AS pick FROM albums
        )
        SELECT id,kind,title,artist,album,notes,genre,artwork_url,music_url,catalog_id,hearted,created_at,updated_at,genre_group
        FROM ranked WHERE pick=1 ORDER BY genre_group COLLATE NOCASE
      `, [userId]),
      findAlbum: (entryId: string, userId: string) => this.one<{ title: string; artist: string }>("SELECT title,artist FROM entries WHERE id=? AND user_id=? AND kind='album'", [entryId, userId]),
      savedAlbums: (userId: string) => this.all<{ title: string; artist: string }>("SELECT title,artist FROM entries WHERE user_id=? AND kind='album'", [userId]),
      savedIdentityKeys: (userId: string) => this.all<{ identity_key: string }>("SELECT identity_key FROM entries WHERE user_id=? AND kind='album'", [userId]),
      get: (entryId: string, userId: string) => this.one('SELECT * FROM entries WHERE id=? AND user_id=?', [entryId, userId]),
      save: (entryId: string, userId: string, data: EntryInput, identityKey: string, stamp: string) => this.saveEntry(entryId, userId, data, identityKey, stamp),
      update: (entryId: string, userId: string, data: EntryInput, identityKey: string, stamp: string) => this.one('UPDATE entries SET kind=?,title=?,artist=?,album=?,notes=?,artwork_url=?,music_url=?,catalog_id=?,genre=?,identity_key=?,updated_at=? WHERE id=? AND user_id=? RETURNING *',
        [data.kind, data.title, data.artist, data.album, data.notes, data.artwork_url, data.music_url, data.catalog_id, data.genre, identityKey, stamp, entryId, userId]),
      heart: (entryId: string, userId: string, hearted: boolean) => this.one("UPDATE entries SET hearted=? WHERE id=? AND user_id=? AND kind='album' RETURNING hearted", [Number(hearted), entryId, userId]),
      delete: (entryId: string, userId: string) => this.one('DELETE FROM entries WHERE id=? AND user_id=? RETURNING id', [entryId, userId]),
      export: (userId: string) => this.all('SELECT kind,title,artist,album,notes,artwork_url,music_url,catalog_id,genre,hearted,created_at,updated_at FROM entries WHERE user_id=? ORDER BY created_at', [userId])
    }
  }

  private async saveEntry(entryId: string, userId: string, data: EntryInput, identityKey: string, stamp: string) {
    const result = await this.one<SavedEntry>('INSERT INTO entries (id,user_id,kind,title,artist,album,notes,artwork_url,music_url,catalog_id,genre,identity_key,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(user_id,identity_key) DO NOTHING RETURNING *',
      [entryId, userId, data.kind, data.title, data.artist, data.album, data.notes, data.artwork_url, data.music_url, data.catalog_id, data.genre, identityKey, stamp, stamp])
    const entry = result || await this.one<SavedEntry>('SELECT * FROM entries WHERE user_id=? AND identity_key=?', [userId, identityKey])
    return { entry, created: Boolean(result) }
  }

  private async listEntries(userId: string, options: EntryListOptions) {
    const sorts: Record<string, string> = {
      updated: 'updated_at DESC, id', updated_oldest: 'updated_at ASC, id', added: 'created_at DESC, id',
      added_oldest: 'created_at ASC, id', artist: 'artist COLLATE NOCASE, title COLLATE NOCASE, id',
      title: 'title COLLATE NOCASE, id', genre: "NULLIF(TRIM(genre), '') COLLATE NOCASE ASC NULLS LAST, artist COLLATE NOCASE, title COLLATE NOCASE, id"
    }
    const conditions = ['user_id=?'], parameters: unknown[] = [userId]
    if (options.query) { conditions.push("instr(lower(title || ' ' || artist || ' ' || notes || ' ' || album), ?) > 0"); parameters.push(options.query) }
    if (options.kind) { conditions.push('kind=?'); parameters.push(options.kind) }
    if (options.genre) { conditions.push('genre=? COLLATE NOCASE'); parameters.push(options.genre) }
    if (options.hearted) conditions.push("kind='album' AND hearted=1")
    const where = conditions.join(' AND ')
    const order = Object.hasOwn(sorts, options.sort) ? sorts[options.sort] : sorts.updated
    const reuseMetadataTotal = options.includeMetadata && conditions.length === 1
    const operations: RawOperation[] = [{ sql: `SELECT * FROM entries WHERE ${where} ORDER BY ${order} LIMIT 60 OFFSET ?`, params: [...parameters, (options.page - 1) * 60] }]
    if (!reuseMetadataTotal) operations.push({ sql: `SELECT count(*) AS total FROM entries WHERE ${where}`, params: parameters })
    if (options.includeMetadata) operations.push(
      { sql: "SELECT count(*) AS total, coalesce(sum(kind='album'),0) AS albums, coalesce(sum(kind='song'),0) AS songs, coalesce(sum(notes!=''),0) AS with_notes FROM entries WHERE user_id=?", params: [userId] },
      { sql: "SELECT DISTINCT genre COLLATE NOCASE AS genre FROM entries WHERE user_id=? AND genre != '' ORDER BY genre COLLATE NOCASE", params: [userId] }
    )
    const result = await this.batch(operations)
    const metadataIndex = reuseMetadataTotal ? 1 : 2
    const stats = options.includeMetadata ? result[metadataIndex][0] : undefined
    const totalRow = result[reuseMetadataTotal ? metadataIndex : 1][0] as { total: number }
    const genres = options.includeMetadata ? (result[metadataIndex + 1] as { genre: string }[]).map(row => row.genre) : undefined
    return { entries: result[0], total: totalRow.total, ...(options.includeMetadata ? { stats, genres } : {}), page: options.page }
  }

  records() {
    return {
      list: (userId: string, query: string, genre: string) => this.listRecords(userId, query, genre),
      export: (userId: string) => this.all('SELECT id,discogs_id,artist,title,label,catalog_number,barcode,year,country,format,genre,cover_url,media_condition,sleeve_condition,notes,review_id,added_at,updated_at FROM records WHERE user_id=? ORDER BY added_at,id', [userId]),
      create: (recordId: string, userId: string, values: unknown[], stamp: string) => this.one('INSERT INTO records (id,user_id,discogs_id,artist,title,label,catalog_number,barcode,year,country,format,genre,cover_url,media_condition,sleeve_condition,notes,added_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING *',
        [recordId, userId, ...values, stamp, stamp]),
      update: (recordId: string, userId: string, values: unknown[], stamp: string) => this.one('UPDATE records SET discogs_id=?,artist=?,title=?,label=?,catalog_number=?,barcode=?,year=?,country=?,format=?,genre=?,cover_url=?,media_condition=?,sleeve_condition=?,notes=?,updated_at=? WHERE id=? AND user_id=? RETURNING *',
        [...values, stamp, recordId, userId]),
      delete: (recordId: string, userId: string) => this.one('DELETE FROM records WHERE id=? AND user_id=? RETURNING id', [recordId, userId]),
      findOwned: (recordId: string, userId: string) => this.one('SELECT id FROM records WHERE id=? AND user_id=?', [recordId, userId]),
      findEntry: (entryId: string, userId: string) => this.one<{ id: string; kind: string }>('SELECT id,kind FROM entries WHERE id=? AND user_id=?', [entryId, userId]),
      setReview: (recordId: string, entryId: string, userId: string, stamp: string) => this.run('UPDATE records SET review_id=?,updated_at=? WHERE id=? AND user_id=?', [entryId, stamp, recordId, userId])
    }
  }

  private async listRecords(userId: string, query: string, genre: string) {
    const conditions = ['user_id=?', "(?='' OR artist LIKE ? OR title LIKE ? OR label LIKE ? OR catalog_number LIKE ?)"]
    const parameters: unknown[] = [userId, query, `%${query}%`, `%${query}%`, `%${query}%`, `%${query}%`]
    if (genre) { conditions.push('genre=? COLLATE NOCASE'); parameters.push(genre) }
    const [rows, genreRows] = await this.batch<{ genre?: string }>([
      { sql: `SELECT * FROM records WHERE ${conditions.join(' AND ')} ORDER BY artist COLLATE NOCASE,title COLLATE NOCASE,added_at DESC`, params: parameters },
      { sql: "SELECT DISTINCT genre COLLATE NOCASE AS genre FROM records WHERE user_id=? AND genre != '' ORDER BY genre COLLATE NOCASE", params: [userId] }
    ])
    return { records: rows, genres: genreRows.map(row => row.genre!) }
  }

  auth() {
    return {
      recordLoginAttempt: async (bucket: string, window: number) => {
        const result = await this.batch<{ attempts: number }>([
          { sql: 'DELETE FROM login_attempts WHERE expires_at<?', params: [Date.now()] },
          { sql: 'INSERT INTO login_attempts VALUES (?,1,?) ON CONFLICT(bucket) DO UPDATE SET attempts=attempts+1 RETURNING attempts', params: [`${bucket}:${window}`, Date.now() + 120000] },
          { sql: 'INSERT INTO login_attempts VALUES (?,1,?) ON CONFLICT(bucket) DO UPDATE SET attempts=attempts+1 RETURNING attempts', params: [`global:${window}`, Date.now() + 120000] }
        ])
        return { ipAttempts: result[1][0]?.attempts ?? 0, globalAttempts: result[2][0]?.attempts ?? 0 }
      },
      accountByEmail: (email: string) => this.one<Account & { password_hash: string }>('SELECT * FROM authorized_accounts WHERE email=? COLLATE NOCASE', [email]),
      createPasswordSession: async (tokenHash: string, expires: number, accountId: string, passwordHash: string, stamp: string) => {
        const result = await this.batch<{ user_id: string }>([
          { sql: 'DELETE FROM sessions WHERE expires_at<?', params: [Date.now()] },
          { sql: 'UPDATE authorized_accounts SET last_login_at=? WHERE id=? AND enabled=1 AND password_hash=?', params: [stamp, accountId, passwordHash] },
          { sql: 'INSERT INTO sessions SELECT ?,id,? FROM authorized_accounts WHERE id=? AND enabled=1 AND password_hash=? RETURNING user_id', params: [tokenHash, expires, accountId, passwordHash] }
        ])
        return result[2].length > 0
      },
      ensureDevAccount: (stamp: string) => this.run("INSERT OR IGNORE INTO authorized_accounts(id,email,role,created_at,updated_at) VALUES('local-user','local@example.test','admin',?,?)", [stamp, stamp]),
      createDevSession: (tokenHash: string, expires: number) => this.run('INSERT INTO sessions VALUES(?,?,?)', [tokenHash, 'local-user', expires]),
      deleteSessionByToken: (tokenHash: string) => this.run('DELETE FROM sessions WHERE token_hash=?', [tokenHash]),
      accountByBearer: (tokenHash: string) => this.one<Account & { token_id: string }>('SELECT a.*,t.id AS token_id FROM api_tokens t JOIN authorized_accounts a ON a.id=t.user_id WHERE t.token_hash=? AND a.enabled=1', [tokenHash]),
      accountBySession: (tokenHash: string) => this.one<Account>('SELECT a.* FROM sessions s JOIN authorized_accounts a ON a.id=s.user_id WHERE s.token_hash=? AND s.expires_at>? AND a.enabled=1', [tokenHash, Date.now()]),
      openRouterCalls: (userId: string) => this.all('SELECT id,requested_at,model,requested_model,cost,result,error FROM openrouter_calls WHERE user_id=? ORDER BY requested_at DESC LIMIT 100', [userId])
    }
  }

  tokens() {
    return {
      list: (userId: string) => this.all('SELECT id,name,created_at,last_used_at FROM api_tokens WHERE user_id=? ORDER BY created_at DESC', [userId]),
      create: (tokenId: string, userId: string, name: string, tokenHash: string, stamp: string) => this.one('INSERT INTO api_tokens(id,user_id,name,token_hash,created_at) SELECT ?,id,?,?,? FROM authorized_accounts WHERE id=? AND enabled=1 RETURNING id',
        [tokenId, name, tokenHash, stamp, userId]),
      delete: (tokenId: string, userId: string) => this.run('DELETE FROM api_tokens WHERE id=? AND user_id=?', [tokenId, userId]),
      touch: (tokenId: string, stamp: string) => this.run('UPDATE api_tokens SET last_used_at=? WHERE id=?', [stamp, tokenId])
    }
  }

  admins() {
    return {
      listAccounts: () => this.all("SELECT id,email,role,enabled,created_at,last_login_at,password_hash!='' AS has_password FROM authorized_accounts ORDER BY created_at"),
      audit: () => this.all('SELECT l.*,a.email AS actor_email,t.email AS target_email FROM audit_log l JOIN authorized_accounts a ON a.id=l.actor_id JOIN authorized_accounts t ON t.id=l.target_id ORDER BY l.created_at DESC LIMIT 100'),
      createAccount: (targetId: string, email: string, role: string, stamp: string, actorId: string, auditId: string) => this.batch([
        { sql: 'INSERT INTO authorized_accounts(id,email,role,created_at,updated_at,created_by) VALUES(?,?,?,?,?,?)', params: [targetId, email, role, stamp, stamp, actorId] },
        { sql: 'INSERT INTO audit_log VALUES(?,?,?,?,?,?)', params: [auditId, actorId, targetId, 'authorize', JSON.stringify({ email, role }), stamp] }
      ]),
      findAccount: (targetId: string) => this.one('SELECT id FROM authorized_accounts WHERE id=?', [targetId]),
      updateAccount: async (targetId: string, role: string, enabled: boolean, stamp: string, actorId: string, auditId: string) => {
        const operations: RawOperation[] = [{ sql: 'UPDATE authorized_accounts SET role=?,enabled=?,updated_at=? WHERE id=?', params: [role, Number(enabled), stamp, targetId] }]
        if (!enabled) operations.push({ sql: 'DELETE FROM sessions WHERE user_id=?', params: [targetId] }, { sql: 'DELETE FROM api_tokens WHERE user_id=?', params: [targetId] })
        operations.push({ sql: 'INSERT INTO audit_log VALUES(?,?,?,?,?,?)', params: [auditId, actorId, targetId, 'update', JSON.stringify({ role, enabled }), stamp] })
        await this.batch(operations)
      }
    }
  }

  openRouter() {
    return {
      log: (call: { id: string; userId: string; requestedAt: string; requestedModel: string; model?: string; cost?: number | null; result?: string; error?: string }) =>
        this.run('INSERT INTO openrouter_calls(id,user_id,requested_at,model,requested_model,cost,result,error) VALUES(?,?,?,?,?,?,?,?)',
          [call.id, call.userId, call.requestedAt, (call.model || call.requestedModel).slice(0, 200), call.requestedModel.slice(0, 200), Number.isFinite(call.cost) ? call.cost : null, (call.result || '').slice(0, 8000), (call.error || '').slice(0, 2000)])
    }
  }
}
