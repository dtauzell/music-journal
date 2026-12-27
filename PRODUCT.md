# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

The primary user is the product owner, using a private journal to save and revisit albums and songs from their listening history. The app also supports additional invited accounts, each with a separate private library.

## Product Purpose

Music Journal is a private, self-hosted journal for albums and songs, built for personal listening history rather than public reviews or social sharing. It lets the user record a note about music and return to those entries later. Success means maintaining a useful personal record of listening and a separate collection of owned records.

## Positioning

Music Journal combines per-account private listening notes with an owned-record collection. It is invitation-only and does not provide public profiles or social sharing.

## Operating Context

The app is used in a web browser and can be installed as a PWA. It can be run locally or self-hosted on Cloudflare Workers with D1. Previously configured macOS Music Shortcuts can still capture currently playing music with an existing capture token; the app no longer provides capture-token setup or management. Private journal operations require a network connection.

## Capabilities and Constraints

- Add albums and songs from iTunes catalog search or manually; save notes, genre, artwork, Apple Music links, and dates.
- Search, filter, sort, browse pages, edit, delete, and export the listening library as JSON.
- Maintain a separate vinyl record collection with Apple Music album search, photo text recognition, manual entry, notes, sorting, and grid/list views. Records are saved by album rather than exact pressing, with an option to create a linked album review.
- Explore album recommendations and musician credits from a saved album.
- Accounts use email and password. There is no public registration, self-service password change, or email password recovery. Account creation and password resets use a local command-line script; administrators can authorize email addresses in Settings.
- Journal entries and collection data are scoped to the signed-in account. Administrators cannot read another account’s entries through the app.
- Previously issued capture credentials can add entries only; they cannot read or edit the journal. Duplicate captures do not overwrite existing notes or metadata. The app no longer provides token setup or management.
- The service worker may cache public app files, but private API responses and records are not cached. Private journal operations need a network connection.
- Apple Journal import is a separate, locally reviewed migration and not a permanent app feature. No Apple Journal export has been supplied for migration.
- Open product decisions: whether the app is intended for users beyond the owner and invited accounts, and any required accessibility standard or specific user needs.

## Brand Commitments

The product is named Music Journal. Its established product language describes it as private and self-hosted, for personal listening history rather than public reviews or social sharing.

## Evidence on Hand

- `README.md` documents product capabilities, setup, account management, privacy, deployment, backup, and AI album discovery.
- `MUSIC_JOURNAL_SPEC.md` documents implemented listening-journal behavior, architecture, authorization, and deliberate exclusions.
- `record_collection.md` documents the vinyl collection feature and scanning workflows.
- `public/SHORTCUT.md` documents legacy macOS Music capture setup for already issued tokens.
- No sample library data is included; new libraries start empty.
