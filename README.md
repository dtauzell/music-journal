# Music Journal

A private music journal for albums and songs, built with Vue 3, TypeScript, Vite, Tailwind CSS, Hono, Cloudflare Workers Static Assets, and D1. Google authenticates users; a database allowlist controls access. Each account has its own notes, records, exports, and revocable capture tokens.

## Run locally

Requires Node.js 22.12+ (or a compatible newer release) and npm.

```sh
npm ci
npm run dev
```

Open **http://127.0.0.1:5173** and select **Open local journal**. This uses real local D1 persistence. No sample listening history is inserted. `npm run dev` initializes local D1 and starts both Vite and Wrangler. `setup:local` creates ignored `.dev.vars` with `DEV_AUTH=true`. The dev sign-in requires both the request hostname and configured application origin to be localhost; it is unavailable on a deployed domain even if the variable is accidentally set. Production has no default administrator or public registration.

Use `127.0.0.1`, not `localhost`, consistently so that origin checks match. If changing Vite's port, update `APP_ORIGIN` in `.dev.vars`. To test the built app through Wrangler alone, set `APP_ORIGIN=http://127.0.0.1:8787`, build, restart Wrangler, and visit port 8787.

```sh
npm run build          # Vue + Worker type checks, production frontend build
npm test               # API/security integration against in-process SQLite
npm run test:browser   # browser workflows; starts isolated local test servers
```

Browser tests need a Playwright Chromium install (`npx playwright install chromium`), or use an installed Chrome with `PLAYWRIGHT_CHANNEL=chrome npm run test:browser`. Test databases are separate from the development journal. The default API tests execute the bundled Worker handler against SQLite without network listeners. To exercise the same suite in Cloudflare workerd, run `TEST_WORKER_RUNTIME=miniflare npm test`. That mode and the browser suite require permission to listen on local ports.

## Configure production

Nothing is deployed automatically. Keep Cloudflare on the Free plan; no R2, KV, Durable Objects, or paid identity service is needed. Provider quotas are shared across all users. Review [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) and [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) before deployment; free capacity is not an unlimited service guarantee.

1. Authenticate Wrangler with your Cloudflare account: `npx wrangler login`.
2. Create the database: `npx wrangler d1 create music-journal`. Replace the placeholder `database_id` in `wrangler.jsonc` with the returned ID.
3. Set `vars.APP_ORIGIN` to the exact public HTTPS URL, with no trailing slash, such as `https://music-journal.YOUR-SUBDOMAIN.workers.dev`.
4. Create an OAuth client in Google Cloud Console, type **Web application**, with consent scopes `openid`, `email`, `profile`. Configure its redirect URI as `https://YOUR-JOURNAL/auth/callback`. If the consent screen is in testing mode, also add your invited users as Google OAuth test users. The app's allowlist and Google's testing list are separate.
5. Store credentials as Worker secrets:

   ```sh
   npx wrangler secret put GOOGLE_CLIENT_ID
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   ```

6. Apply schema migrations: `npx wrangler d1 migrations apply music-journal --remote`.
7. Generate a bootstrap administrator SQL file: `node scripts/bootstrap-admin.mjs YOUR-GOOGLE-EMAIL`. Inspect `private/bootstrap-admin.sql`, then apply it: `npx wrangler d1 execute music-journal --remote --file private/bootstrap-admin.sql`. Only this initial administrator needs SQL setup; manage later accounts in Settings. The file is ignored by Git.
8. Run the checks above. When ready to deploy, run `npm run deploy`. Do not set `DEV_AUTH` remotely. Verify sign-in with an authorized and unauthorized Google account, and run the macOS Shortcut once.

OAuth uses authorization code + PKCE, single-use state, a browser state cookie, nonce, and Google ID-token signature/issuer/audience/expiry verification with `jose`. Production sessions use Secure, HttpOnly, SameSite=Lax, host-only cookies. The app does not retain Google access or refresh tokens. See [Google OAuth documentation](https://developers.google.com/identity/protocols/oauth2/web-server).

For local Google testing add `http://127.0.0.1:5173/auth/callback` to your OAuth client's allowed redirects, put the client ID/secret in `.dev.vars`, and restart Wrangler. Do not commit that file.

## What it does

- Search the iTunes catalog for albums or songs, or add records manually.
- Edit a private note and metadata, see original/updated dates, and delete records with confirmation.
- Filter by album/song or genre, search title/artist/album/notes, sort, and paginate.
- Reference cover artwork by HTTPS URL; broken/missing images get a record illustration.
- Export the complete current user's library as JSON.
- Generate/revoke capture-only tokens; capture playing music with a macOS Shortcut. See [Shortcut setup](public/SHORTCUT.md).
- Administer authorized Google accounts and view account-change audit history. App administrators cannot read other users' notes.
- Disable an account to revoke sessions and tokens immediately on subsequent requests; preserve its music. Re-enabling requires signing in and creating new tokens.
- Install as a PWA in supported browsers. The service worker caches only public application assets. Reading and writing private data requires a network connection.

## API and data rules

All `/api/*` routes except `/api/config` require a valid session. Cookie-authenticated writes require an exact matching `Origin`. There is no cross-origin CORS policy. A bearer token is accepted **only** at `POST /api/capture`; bearer tokens cannot list entries, administer accounts, export, or edit notes. Tokens and sessions are stored as SHA-256 hashes, never plaintext.

| Method | Route | Purpose |
| --- | --- | --- |
| GET | `/api/me` | Current account |
| GET/POST | `/api/entries` | Filtered list / create |
| PUT/DELETE | `/api/entries/:id` | Edit / delete own record |
| GET | `/api/search?q=…&kind=album` | Catalog search (also `song`) |
| POST | `/api/capture` | Capture music without overwriting duplicates |
| GET | `/api/export` | Full JSON export |
| GET/POST | `/api/tokens` | List / create capture tokens |
| DELETE | `/api/tokens/:id` | Revoke own token |
| GET/POST | `/api/admin/accounts` | List / authorize accounts |
| PATCH | `/api/admin/accounts/:id` | Set role and enabled status |
| GET | `/api/admin/audit` | Latest 100 authorization changes |

Capture/create payload: `kind` (`album` or `song`), required `title` and `artist`, optional `album`, `notes`, `artwork_url`, `music_url`, and string `catalog_id`. Capture may enrich missing artwork from an exact catalog match. Responses include `entry` and `created` (HTTP 201 for new, 200 for duplicate). Bearer-token capture returns only `entry.id`, never existing notes or metadata. Identity is normalized kind + artist + title + album for songs, unique per user. Duplicate captures preserve all existing fields and timestamps. Different editions with the same artist/title are intentionally treated as one record; put edition detail in the title if needed.

Personal queries always include `user_id`; API callers cannot choose that field. Allowlist email is used only to bind the first verified Google identity, and later logins follow its stable subject. A transactional database trigger prevents disabling/demoting the last active administrator. Role changes are effective on the next request. Administrator privileges in this UI do not prevent the owner of the Cloudflare account from directly accessing D1.

Bodies are limited to 80 KB, notes to 50,000 characters, and catalog queries to 200 characters. Catalog search is authenticated and requested explicitly. API outage/manual entry fallback is supported. Production OAuth, provider quotas, real catalog behavior, and Music automation still require verification against the configured accounts/devices.

## Design and migration

[Design decisions](MUSIC_JOURNAL_SPEC.md) records the final architecture from the shared planning conversation. The linked conversation did not expose the downloadable Markdown attachments, so this repository documents the visible final decisions rather than claiming to reproduce those files verbatim.

[Apple Journal migration](APPLE_JOURNAL_MIGRATION.md) is a separate one-off task. There is deliberately no import screen, archive parser, or speculative export-format handling in the application. Keep private exports, generated SQL, and migration data under ignored `private/` or `imports/`.

### Authentication safeguards

Sign-in initiation has per-IP and global minute limits. Apply all migrations before using the updated Worker. Local startup applies them automatically.

For the first login, automatic email-to-subject binding supports Gmail and Google Workspace accounts. An unmanaged third-party email requires the administrator to verify its Google subject independently and bind `authorized_accounts.google_subject` through reviewed D1 SQL before signing in. The app displays an identity verification message for these accounts. Existing bound subjects continue to work.

An interrupted save keeps the draft in tab-scoped session storage and restores it after the same account signs in again. Closing the editor or saving removes the saved draft. The application sends its expected account ID on API requests to detect stale tabs after an account switch.
