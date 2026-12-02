# Music Journal

Music Journal is a private, self-hosted journal for albums and songs. Save a record, write a note about it, and return to it later. It is designed for personal listening history rather than public reviews or social sharing.

Each account has its own library. Sign-in is by Google, and an administrator must authorize each account. Administrators can manage access but cannot read another account's entries through the app.

## What you can do

- Add albums and songs by searching the iTunes catalog or entering them manually.
- Keep a note, genre, artwork, Apple Music link, and dates with each entry.
- Search your library, filter by album or song and genre, sort, and browse pages.
- Edit or delete entries, and export your library as JSON.
- Optionally save the currently playing music from the macOS Music app using a Shortcut. Capture credentials can only add entries; they cannot read or edit your journal. See [Shortcut setup](public/SHORTCUT.md).
- Install the app as a PWA in supported browsers. The app shell may be cached, but private journal data requires a network connection.

The app starts with an empty library. It does not include sample data. Apple Journal import is a separate, locally reviewed migration; see [Apple Journal migration](APPLE_JOURNAL_MIGRATION.md).

## Run locally

Requires Node.js 22.12 or newer and npm.

```sh
./run-dev.sh
```

Then open **http://127.0.0.1:5173** and choose **Open local journal**. The local setup creates an ignored `.dev.vars` file, applies database migrations, and starts the frontend and API. Your local entries are stored in Wrangler's local D1 database under `.wrangler/`. Use `127.0.0.1` consistently rather than switching to `localhost`.

To stop the app, press **Ctrl+C** in the terminal. To run the underlying commands directly, use `npm ci` once and then `npm run dev`.

## Checks

```sh
npm run build          # type checks and production frontend build
npm test               # API and authentication tests
npm run test:browser   # browser workflows
```

Browser tests require Playwright Chromium (`npx playwright install chromium`) or an installed Chrome (`PLAYWRIGHT_CHANNEL=chrome npm run test:browser`). Tests use isolated databases. The API tests run against SQLite by default; `TEST_WORKER_RUNTIME=miniflare npm test` runs them with Miniflare. Browser tests and Miniflare need permission to listen on local ports.

## Deploy to Cloudflare

Deployment is optional. Running the app locally does not publish it. A deployed instance uses Cloudflare Workers for the application, D1 for data, and Google OAuth for sign-in. There is no public registration or default production administrator.

Before deployment, create a Cloudflare D1 database and a Google OAuth web client. Configure the Google callback URL as `https://YOUR-JOURNAL/auth/callback` and request the `openid`, `email`, and `profile` scopes. If Google's consent screen is in testing mode, add invited users there as well as to Music Journal's account allowlist.

1. Log in to Cloudflare with `npx wrangler login`.
2. Create the database with `npx wrangler d1 create music-journal`, then replace the placeholder `database_id` in `wrangler.jsonc` with the returned ID.
3. Set `vars.APP_ORIGIN` in `wrangler.jsonc` to the exact public HTTPS origin, with no trailing slash.
4. Save the OAuth credentials as Worker secrets:

   ```sh
   npx wrangler secret put GOOGLE_CLIENT_ID
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   ```

5. Apply migrations with `npx wrangler d1 migrations apply music-journal --remote`.
6. Generate the first administrator's SQL with `node scripts/bootstrap-admin.mjs YOUR-GOOGLE-EMAIL`. Review `private/bootstrap-admin.sql`, then apply it with `npx wrangler d1 execute music-journal --remote --file private/bootstrap-admin.sql`. Keep the generated file private; it is ignored by Git. The first administrator can then authorize later accounts in Settings.
7. Build and deploy with `npm run deploy`.

Do not set `DEV_AUTH` in production. Review Cloudflare [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) and [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) for current service constraints. Production Google sign-in and macOS Music capture should be verified with the accounts and devices you plan to use.

For local Google OAuth testing, add `http://127.0.0.1:5173/auth/callback` to the Google client's allowed redirect URLs, put the client ID and secret in the ignored `.dev.vars`, and restart the app. Never commit credentials.

## Privacy and access

- Notes, entries, tokens, and sessions are scoped to the signed-in account.
- Google access and refresh tokens are not retained. Session and capture tokens are stored as hashes.
- A capture token can only call the capture endpoint. Duplicate captures do not overwrite existing notes or metadata.
- Disabling an account revokes its sessions and capture tokens while preserving its entries.
- The service worker caches public application files only; private API responses are not cached.

See [design notes](MUSIC_JOURNAL_SPEC.md) for architecture and behavior details. The project is licensed under the [MIT License](LICENSE).
