# One-time Apple Journal migration

Handle this as a separate local Codex task after the app and database exist. Do not add an import feature to the web app or guess the export's structure.

1. Export Apple Journal using the controls available in the installed Apple Journal version. Keep the original archive unchanged under ignored `private/` or `imports/`; retain a backup.
2. Inspect a small sample and document the actual HTML/JSON/media structure. Extract archives safely: reject absolute paths, parent traversal, symlinks escaping the destination, and unreasonable expansion sizes. Never execute exported HTML or scripts.
3. Create a standalone Python script specific to that format, with dry-run as the default. Identify only music-related records. Extract album/song title, artist, original notes, original dates, artwork references, and Apple Music links where present. Preserve note text and original timezone information; explicitly resolve ambiguous dates.
4. Produce a local review file with proposed records, source filenames, confidence, skipped entries, and duplicate candidates. Uncertain artist/title matches must be reported for review, not silently inferred. External metadata searches must use only approved music terms, never whole personal journal entries.
5. Obtain review of that concrete preview before importing. Match the destination authorized account by email and resolve its actual account ID. Preserve original `created_at`/`updated_at`; use UTC ISO timestamps compatible with the application. Include stable source fingerprints in an external migration ledger to make retries safe.
6. Use the same identity normalization as `identity()` in `worker/index.ts` (including Unicode NFKC, lowercase, and album for songs). Check existing `(user_id, identity_key)` records. Do not overwrite any existing notes. Multiple source notes for the same album require a reviewed merge into a new record or a report for manual action.
7. Test the reviewed records against local D1 first and verify count, dates, Unicode, quotes/newlines, ownership, and retry behavior. Use bound SQL where possible, or correctly escaped generated SQL. Keep SQL private; do not send credentials or notes to logs.
8. Export/backup production D1 before an approved production import. Apply only approved records in bounded transactional batches, keeping a manifest of inserted IDs. Verify in the app and export JSON afterward. Rollback should delete only those inserted IDs for the intended user; never clear a whole table.

The capture API intentionally does not accept historical timestamps or overwrite existing notes. A reviewed one-time D1 migration is the appropriate path for preserving dates. Local image attachments are not automatically public artwork URLs; choose an approved remote catalog image or leave artwork blank.

## Prompt for the later task

> Inspect my Apple Journal export and create a standalone Python migration script compatible with this repository's D1 schema. Extract only music-related notes, preserve original text and dates, and report uncertain matches. Generate a dry-run preview for review, resolve my authorized account, prevent duplicates and overwritten notes, and test locally before proposing production changes. Keep all private exports, SQL, previews, and migration logs out of Git. Do not add an import screen to the application.

No export has been supplied and no real journal data has been migrated.

## Current extraction and preparation

The current private preview is `private/apple-journal/review.html`. It contains 80 candidates without extraction flags, including the combined Medusa Quartet reviews, and two unresolved catalog records. The original export gives a calendar date only; the proposed timestamps use noon in America/Chicago.

After reviewing the preview and deciding how to handle the flagged records, prepare SQL for the intended authorized account:

```sh
python3 scripts/prepare_journal_import.py --email YOUR-GOOGLE-EMAIL
```

This creates `private/apple-journal/import.sql` without accessing D1. It includes only unflagged candidates, scopes inserts by the enabled account email, and uses a per-user unique constraint to leave existing notes untouched. It fills an empty genre on a matching existing entry without replacing a manually assigned genre. Verify the account exists: a missing or disabled account causes the generated inserts to insert zero rows. Review the file and back up D1 before any execution. It is ignored by Git and contains private notes. The SQL cannot detect existing records until it is applied to a specific database; inspect the target and compare identities before production use. The two unresolved entries require separate decisions and are not included. The Medusa Quartet entry contains both dated notes, with the earlier date as creation and the later date as update.
