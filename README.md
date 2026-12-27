# Music Journal

Music Journal is a private, self-hosted journal for albums and songs. Save a record, write a note about it, and return to it later. It is designed for personal listening history rather than public reviews or social sharing.

Each account has its own library. People sign in with an email address and password; accounts are created or reset with a local command-line script. There is no public registration or email-based password recovery. Administrators can manage account access but cannot read another account's entries through the app.

## What you can do

- Add albums and songs by searching the iTunes catalog or entering them manually.
- Keep a separate vinyl record collection with Apple Music album search, photo text recognition, or manual entry. Records are saved by album and do not track exact pressings. Add a linked journal review when you want to write about a record.
- Keep a note, genre, artwork, Apple Music link, and dates with each entry.
- Search your library, filter by album or song and genre, sort, and browse pages.
- Edit or delete entries, and export your library as JSON.
- Previously configured macOS Music Shortcuts can still save the currently playing music. The app no longer provides token setup or management; capture credentials can only add entries and cannot read or edit your journal.
- Install the app as a PWA in supported browsers. The app shell may be cached, but private journal data requires a network connection.

The app starts with an empty library. It does not include sample data. Apple Journal import is a separate, locally reviewed migration; see [Apple Journal migration](APPLE_JOURNAL_MIGRATION.md).

## Run locally

Requires Node.js 22.12 or newer and npm.

```sh
./run-dev.sh
```

Then open **http://127.0.0.1:5173**. The local setup creates an ignored `.dev.vars` file with local-only sign-in and a random password pepper, applies database migrations, and starts the frontend and API. Your local entries are stored in Wrangler's local D1 database under `.wrangler/`. Use `127.0.0.1` consistently rather than switching to `localhost`.

To open the local app from a phone on the same Wi-Fi, start it with `./run-dev.sh --lan`. The script binds the frontend and API to the network, chooses this computer's private IPv4 address as the local app origin, and prints the address to open on your phone. Stop it with **Ctrl+C**. Your computer's firewall must allow ports 5173 and 8787. LAN mode is for a trusted local network; do not use it on public Wi-Fi.

Local development has an **Open local journal** shortcut. To create an account and try password sign-in locally, run this in another terminal:

```sh
node scripts/manage-user.mjs --local --role admin you@example.com
```

The script prompts for the password without echoing it. To stop the app, press **Ctrl+C** in the dev terminal. To run the underlying commands directly, use `npm ci` once and then `npm run dev`.

## Manage accounts and passwords

Use the account script for initial setup, creating an account directly, or resetting its password. The password is entered at a hidden prompt; it is never passed as a command-line argument or written to a generated SQL file.

```sh
# Create the first local administrator
node scripts/manage-user.mjs --local --role admin you@example.com

# Create a regular user or reset a password in the local database
node scripts/manage-user.mjs --local friend@example.com

# Create the first production administrator
node scripts/manage-user.mjs --remote --role admin you@example.com

# Reset a production password (the account's role is preserved)
node scripts/manage-user.mjs --remote friend@example.com
```

The script requires the corresponding D1 migrations to have been applied. `--role admin` sets the role when creating a new account; an existing account's role is always preserved by the script. Resetting a password revokes that account's existing sessions and preserves its enabled state. Admins can also authorize email addresses in Settings; run the script separately to set the new account's password. There is no self-service registration, password change screen, or email recovery flow.

Passwords are stored as salted PBKDF2-SHA-256 hashes with a separate `AUTH_PEPPER` secret, not as plaintext. Cloudflare Workers currently caps PBKDF2 at 100,000 iterations, below OWASP's PBKDF2-SHA-256 recommendation; the separate pepper helps protect hashes if only the database is exposed. Keep a secure backup of the pepper: losing it means existing passwords must be reset with the account script.

## Checks

```sh
npm run build          # type checks and production frontend build
npm test               # API and authentication tests
npm run test:browser   # browser workflows
```

Browser tests require Playwright Chromium (`npx playwright install chromium`) or an installed Chrome (`PLAYWRIGHT_CHANNEL=chrome npm run test:browser`). Tests use isolated databases. The API tests run against SQLite by default; `TEST_WORKER_RUNTIME=miniflare npm test` runs them with Miniflare. Browser tests and Miniflare need permission to listen on local ports.

## AI album discovery

Open a saved album and choose **What should I listen to next?**. [DeepSeek Flash Latest](https://openrouter.ai/~deepseek/deepseek-flash-latest) suggests albums from the selected title and artist. Music Journal checks the suggestions against the Apple catalog and shows up to three matches. OpenRouter charges the rate of the model selected by that alias. Journal notes stay in D1.

For local development, set `OPENROUTER_API_KEY` in the ignored `.dev.vars` file and restart the dev server. For production, set it as a Worker secret.

```sh
npx wrangler secret put OPENROUTER_API_KEY
```

When Apple’s catalog search is unavailable or rate limiting the Worker, text searches fall back to OpenRouter web search if `OPENROUTER_API_KEY` is configured. The fallback only returns results backed by Apple Music page citations.

## Deploy to Cloudflare

Deployment is optional. Running the app locally does not publish it. A deployed instance uses Cloudflare Workers for the application and D1 for data. Before deploying, create a D1 database with `npx wrangler d1 create music-journal` and choose the `workers.dev` address or custom domain for the app.

1. Log in with `npx wrangler login`.
2. Replace the placeholder `database_id` in `wrangler.jsonc` with the UUID returned by the D1 create command.
3. Set `vars.APP_ORIGIN` in `wrangler.jsonc` to the exact public HTTPS origin, with no trailing slash.
4. Apply migrations and deploy the Worker once (this revokes any sessions from a prior authentication version):

   ```sh
   npx wrangler d1 migrations apply music-journal --remote
   npm run deploy
   ```

5. Generate a random secret with `openssl rand -hex 32`. Save it in your password manager, then configure it as a Worker secret with `npx wrangler secret put AUTH_PEPPER`. Wrangler deploys the secret as a Worker version. Enter that same secret when the account script prompts for it in remote mode. Never put it in `wrangler.jsonc` or commit it.

6. Create your first administrator:

   ```sh
   node scripts/manage-user.mjs --remote --role admin you@example.com
   ```

   Enter the exact `AUTH_PEPPER` value configured in step 4, then choose a password. The app is reachable at the configured origin; only accounts you create or authorize can sign in.

For new accounts, authorize the email in Settings and then run `node scripts/manage-user.mjs --remote person@example.com` from your machine to set their password. To reset a password, run that command again. No email provider or Google OAuth client is needed.

Cloudflare Workers Free allows 10 ms of CPU time per request, while password hashing adds CPU work. Verify password sign-in on your deployed account; if it exceeds the Free limit, Workers Paid has a higher CPU limit. See [Workers limits](https://developers.cloudflare.com/workers/platform/limits/).

Do not set `DEV_AUTH` in production. Review Cloudflare [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) and [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) for current service constraints. If using a custom domain, configure it for the Worker and set `APP_ORIGIN` to its HTTPS origin.

## Back up and restore the database

Download the D1 database as a restorable SQL dump containing the schema and data:

```sh
# Production database
npm run backup -- --remote

# Local development database
npm run backup -- --local

# Custom location
npm run backup -- --remote --output /path/to/music-journal.sql
```

By default, backups are written to `~/Music/MusicJournalBackups/` as `music-journal-<local|remote>-<UTC timestamp>.sql`, with mode `0600`. Remote backups need `npx wrangler login` or a `CLOUDFLARE_API_TOKEN` that can read D1. Cloudflare may make a remote database unavailable for queries while an export runs, so schedule backups for a quiet period.

The dump includes the schema, every row, account password hashes, and session/capture token hashes. Store it securely, and keep `AUTH_PEPPER` backed up separately; it is not in the database or dump.

To replace a database with a backup created by `npm run backup`:

```sh
npm run restore -- --remote ~/Music/MusicJournalBackups/music-journal-remote-TIMESTAMP.sql

# Local development database
npm run restore -- --local ~/Music/MusicJournalBackups/music-journal-local-TIMESTAMP.sql
```

The restore replaces the target's schema and data in one atomic import; if Wrangler rejects the file, the target is unchanged. If the target already has tables, the script first saves it to `~/Music/MusicJournalBackups/music-journal-<local|remote>-pre-restore-<UTC timestamp>.sql` (mode `0600`). In an interactive terminal it asks you to type `restore`; pass `--yes` for non-interactive use.

Restoring an older backup also restores its migration history; apply any newer migrations afterward. Password hashes in the backup only work with the same `AUTH_PEPPER` that was configured when the backup was created.

## Privacy and access

- Notes, entries, tokens, and sessions are scoped to the signed-in account.
- Password hashes use a random salt and the server-side `AUTH_PEPPER`. Session and capture tokens are stored as hashes.
- A capture token can only call the capture endpoint. Duplicate captures do not overwrite existing notes or metadata.
- Disabling an account revokes its sessions and capture tokens while preserving its entries.
- The service worker caches public application files only; private API responses are not cached.

See [design notes](MUSIC_JOURNAL_SPEC.md) for architecture and behavior details. The project is licensed under the [MIT License](LICENSE).
