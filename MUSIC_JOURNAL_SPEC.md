# Music Journal — implemented design

Source: [shared planning conversation](https://chatgpt.com/share/6b0f2084-082c-83e9-a591-e45a39617694). This document consolidates the visible final decisions; it is not a copy of the chat's unavailable downloadable attachments.

## Product

An invitation-only, multi-user journal of albums and individual songs. Each entry tracks title, artist, album for songs, one editable plain-text note, remote cover artwork, a music link, catalog identifier when available, and creation/update dates. Users can add from catalog search or manually, edit, delete, search, sort, filter, and export JSON. Initial libraries are empty. All data is private per user.

## Architecture

- Vue 3 + TypeScript + Vite, Tailwind integration and application CSS.
- One Cloudflare Worker using Hono, with Workers Static Assets for the built frontend.
- D1/SQLite for accounts, notes, sessions, OAuth state, token hashes, and authorization audit events.
- Google OAuth for identity; no Supabase, Netlify, paid identity provider, or Apple login in the initial version.
- iTunes catalog search for metadata and remote artwork. No R2 uploads.
- Installable web app shell; network required for private journal operations. Never cache API responses or personal records in the service worker.

## Authorization

`authorized_accounts` contains unique case-insensitive email, stable Google subject bound on first successful verified login, role (`admin`/`user`), enabled state, created/updated timestamps, authorizing administrator, and last login. Bootstrap the first administrator with a local SQL-generation script; manage later users in the application. No self-registration.

Every request loads the active account from D1. Every personal-data query is scoped to that account, including administrators. Disablement atomically revokes sessions and capture tokens without deleting notes. Re-enabling restores library access after a new sign-in. A SQLite trigger protects the final active administrator even under concurrent updates. Account additions and changes append audit records.

Google sign-in uses PKCE, nonce, state bound to an HttpOnly cookie, single-use expiring server-side state, and cryptographic ID-token verification. Cookie writes enforce the configured origin. Sessions expire after seven days; cookies are Secure in HTTPS deployment. Session and capture credentials are hashed in D1. Dev sign-in is explicitly enabled only in ignored local variables and requires localhost request and app origins.

## Capture

A macOS Shortcut calls the supplied shell script to read Music's current track with JavaScript for Automation and POST to `/api/capture`. Tokens live in the user's Keychain and are shown once when generated. They authorize capture only, never read/export/edit/admin operations. An exact artist/title match can enrich artwork. Failure to enrich does not prevent saving.

Entry identity normalizes Unicode, case, and outer whitespace. It includes kind, artist, title, and album for songs. A database unique constraint scopes identity per user. Duplicate capture returns the old entry without overwriting notes, dates, or other fields. Users may intentionally distinguish editions in the title.

## Validation and delivery

API tests run the bundled Worker handler against isolated SQLite, with an optional Miniflare/D1 mode, to verify identity isolation, duplicates, authorization, revocation, origin validation, last-admin protection, and input handling. Browser tests exercise the local application against a real Worker and D1. Real Google OAuth and macOS Music automation need account/device verification after configuration. No deployment is performed as part of initial implementation.

## Deliberately separate

Apple Journal import is a one-time, locally reviewed migration once an actual export is supplied. See APPLE_JOURNAL_MIGRATION.md. It is not a permanent web feature. Apple sign-in, public sharing, ratings, social features, file uploads, offline note synchronization, and streaming playback are outside this implementation.
