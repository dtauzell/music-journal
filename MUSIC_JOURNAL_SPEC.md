# Music Journal — implemented design

This document consolidates the visible final decisions; it is not a copy of the chat's unavailable downloadable attachments.

## Product

An invitation-only, multi-user journal of albums and individual songs. Each entry tracks title, artist, album for songs, one editable plain-text note, remote cover artwork, a music link, catalog identifier when available, and creation/update dates. Users can add from catalog search or manually, edit, delete, search, sort, filter, and export JSON. Initial libraries are empty. All data is private per user.

## Architecture

- Vue 3 + TypeScript + Vite, Tailwind integration and application CSS.
- One Cloudflare Worker using Hono, with Workers Static Assets for the built frontend.
- D1/SQLite for accounts, notes, sessions, rate-limit buckets, token hashes, and authorization audit events.
- Email/password authentication; account creation and password resets are performed by a local CLI script. No public registration or email recovery.
- iTunes catalog search for metadata and remote artwork. No R2 uploads.
- Installable web app shell; network required for private journal operations. Never cache API responses or personal records in the service worker.

## Authorization

`authorized_accounts` contains unique case-insensitive email, salted password hash, role (`admin`/`user`), enabled state, created/updated timestamps, authorizing administrator, and last login. Create the first administrator and set/reset passwords with `scripts/manage-user.mjs`; administrators can authorize later email addresses in the application. No self-registration. The unused `google_subject` column remains for compatibility with existing D1 databases.

Every request loads the active account from D1. Every personal-data query is scoped to that account, including administrators. Disablement atomically revokes sessions and capture tokens without deleting notes. Re-enabling restores library access after a new sign-in. A SQLite trigger protects the final active administrator even under concurrent updates. Account additions and changes append audit records.

Passwords use PBKDF2-SHA-256 with a random per-password salt, 100,000 iterations (the Workers runtime cap), and a secret pepper stored outside D1. Login attempts are rate limited by IP and globally. The account script prompts for passwords without echoing them; no password recovery email is sent. Cookie writes enforce the configured origin. Sessions expire after seven days; cookies are Secure in HTTPS deployment. Session and capture credentials are hashed in D1. Dev sign-in is explicitly enabled only in ignored local variables and requires localhost request and app origins.

## Capture

A macOS Shortcut calls the supplied shell script to read Music's current track with JavaScript for Automation and POST to `/api/capture`. Tokens live in the user's Keychain and are shown once when generated. They authorize capture only, never read/export/edit/admin operations. An exact artist/title match can enrich artwork. Failure to enrich does not prevent saving.

Entry identity normalizes Unicode, case, and outer whitespace. It includes kind, artist, title, and album for songs. A database unique constraint scopes identity per user. Duplicate capture returns the old entry without overwriting notes, dates, or other fields. Users may intentionally distinguish editions in the title.

## Validation and delivery

API tests run the bundled Worker handler against isolated SQLite, with an optional Miniflare/D1 mode, to verify identity isolation, duplicates, authorization, revocation, origin validation, last-admin protection, and input handling. Browser tests exercise the local application against a real Worker and D1. Real Cloudflare password sign-in and macOS Music automation need account/device verification after configuration. No deployment is performed as part of initial implementation.

## Deliberately separate

Apple Journal import is a one-time, locally reviewed migration once an actual export is supplied. See APPLE_JOURNAL_MIGRATION.md. It is not a permanent web feature. Apple sign-in, public sharing, ratings, social features, file uploads, offline note synchronization, and streaming playback are outside this implementation.
