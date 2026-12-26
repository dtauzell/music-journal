# Impeccable Session Notes — 2026-12-26

## Completed

- Ran `$impeccable init` and created `PRODUCT.md` after reviewing the README and project documentation.
- User confirmed the README product description is accurate and identified themself as the primary user.
- Ran `$impeccable critique` for `src/App.vue` using independent design and evidence assessments.
- Saved the critique snapshot at `.impeccable/critique/2026-12-26T18-46-50Z__src-app-vue.md`.
- No UI implementation changes were made.

## Product facts captured

Music Journal is a private, self-hosted web journal for albums and songs, designed for personal listening history rather than public reviews or social sharing. The owner is the primary user; the app also supports invited accounts with separate private libraries. It has a separate vinyl record collection, macOS Music capture through a Shortcut, catalog search, notes, library organization, and JSON export. Private journal operations need a network connection. Apple Journal import is a separate reviewed migration, not an app feature. Open decisions recorded in `PRODUCT.md`: whether the product is intended for people beyond the owner and invited accounts, and any accessibility standard or specific user needs.

Product evidence read: `README.md`, `MUSIC_JOURNAL_SPEC.md`, `record_collection.md`, `public/SHORTCUT.md`, and `APPLE_JOURNAL_MIGRATION.md`.

## Critique report

Method: dual-agent (A: `/root/critique_design` · B: `/root/critique_evidence`)

### Design Health Score

| # | Heuristic | Score | Key issue / next point |
|---|---|---:|---|
| 1 | Visibility of System Status | 3 | F1 → 4: show refresh progress for an already populated library. |
| 2 | Match System / Real World | 3 | F2 → 4: explain record-condition grading shorthand. |
| 3 | User Control and Freedom | 3 | F3 → 4: add recovery after deleting a record. |
| 4 | Consistency and Standards | 3 | F4 → 4: make mobile navigation labels and active state easier to scan. |
| 5 | Error Prevention | 3 | F3 → 4: make record deletion reversible. |
| 6 | Recognition Rather Than Recall | 3 | F2 → 4: explain “VG+” and other grading shorthand in context. |
| 7 | Flexibility and Efficiency of Use | 2 | F5 → 3: provide a faster path for frequent library actions. |
| 8 | Aesthetic and Minimalist Design | 3 | F6 → 4: reduce simultaneous controls and progressively disclose optional fields. |
| 9 | Error Recovery | 2 | F7 → 3: put actionable failure guidance beside the affected operation. |
| 10 | Help and Documentation | 2 | F8 → 3: provide task-focused help in the relevant screens. |
| **Total** | | **27/40** | Coherent system; recovery, guidance, and decision density are the main gaps. |

### Design specificity and overall impression

The interface feels authored for Music Journal in its privacy framing, distinction between listening history and owned vinyl, and music-specific discovery and capture flows. The library toolbar and settings panels use familiar utility patterns, and manual record entry presents many details without making required information stand out.

The app has a clear product structure and gives useful scaffolding to its record-photo workflow. A busy library surface makes secondary choices compete with the primary act of recording or revisiting music. Failures and deletion need stronger recovery support.

### What’s working

- Listening history and owned records are distinct. “My library” and “Records” map to the product’s two kinds of memory.
- Empty states give users a next step. The library explains what to do and offers an add action; filtered empty results offer a clear-filter action.
- Record identification is staged. Photo capture, review, progress feedback, candidate details, and “Already owned” indicators help users choose a pressing.

### Priority issues

- **[F6 · P2] Reduce competing library controls and record-form density.** The toolbar groups search, filters, sorting, layout, and secondary browsing actions; manual entry shows many optional fields beside required fields. Prioritize search and add, group secondary browsing, and disclose optional metadata progressively. Suggested command: `$impeccable distill`.
- **[F7 · P2] Make errors actionable and local.** General alerts use thrown error text and sit apart from the affected controls. Translate common failures, preserve entered values, and add the next step beside the operation. Suggested command: `$impeccable harden`.
- **[F3 · P2] Let users recover from record deletion.** Inline confirmation prevents a stray click but offers no undo after removal. Add an undo action or recoverable deleted state. Suggested command: `$impeccable harden`.
- **[F4 · P2] Clarify mobile navigation.** The mobile sidebar hides navigation text and leaves icon-only controls, making destinations and active page harder to scan. Keep short visible labels or show the current destination prominently. Suggested command: `$impeccable adapt`.
- **[F2 · P2] Explain record-condition grading.** “VG+” is used as an example without explaining the shorthand. Add concise inline help for media and sleeve condition grades. Suggested command: `$impeccable clarify`.

### Persona red flags

- **Alex — Impatient Power User:** Search and sorting exist, but repeated library actions have no visible keyboard accelerator or other fast path. Large libraries still depend on page-by-page navigation.
- **Sam — Accessibility-Dependent User:** Labels, status regions, and visible focus styles appear in source. Mobile navigation hides visible text, and keyboard focus behavior after tab changes, dialogs, and errors needs verification.
- **Listening Archivist — project-specific owner persona:** Notes, dates, search, and privacy framing support revisiting listening history. The toolbar competes with that task, first-use has no example entry, and record deletion has no recovery path.

### Minor observations

- F1: Refreshing a populated library leaves old cards visible without a clear loading treatment or completion announcement.
- F5: No fast path is apparent for frequent add, search, or navigation actions.
- F8: The app lacks visible task guidance for adding music, choosing a pressing, or recovering from a failed save. The settings guide covers Shortcut setup rather than these everyday tasks.

### Questions to consider

- Could the library open on a calm “recently added” view, with genre, sort, layout, and recommendation controls available when needed?
- What is the smallest useful record form for someone who simply wants to remember what they own?
- Would an example entry help a first-time user understand what a listening note can contain?

### All findings

| ID | P | H | Where | What | Fix |
|---|---|---|---|---|---|
| F1 | P2 | 1 | `src/App.vue:493-495` | Refreshing a populated library leaves old entries visible without clear progress; users may not know if a filter or sort update is underway. | Show restrained progress near results while retaining content, then announce completion. |
| F2 | P2 | 2, 6 | `src/App.vue:519-520`, `595-596` | “VG+” is used without explaining record grading shorthand. | Add inline plain-language explanations or a help link for media and sleeve grades. |
| F3 | P2 | 3, 5 | `src/App.vue:653-660`, `672-679` | Confirmed record deletion has no undo or recovery. | Add a brief undo action or a recoverable recently deleted state. |
| F4 | P2 | 4 | `src/App.vue:482-483`; mobile sidebar rules in `src/style.css` | Mobile navigation hides text labels and makes destinations and active page harder to scan. | Retain short visible labels or show a prominent active-page label. |
| F5 | P3 | 7 | `src/App.vue:487-497` | Frequent library actions have no apparent keyboard accelerator or other fast path. | Add a small, discoverable shortcut set with a reference in Settings. |
| F6 | P2 | 8 | `src/App.vue:488-489`, `510-522` | Multiple independent toolbar controls compete, and optional record metadata appears alongside required fields. | Prioritize core actions, group secondary browsing, and progressively disclose optional metadata. |
| F7 | P2 | 9 | `src/App.vue:502`, `485-486`, record save/search handlers | General alerts use thrown error text and are separate from the affected operation, without consistently giving a recovery step. | Translate common failures, preserve form values, and place retry or alternate-path guidance by the operation. |
| F8 | P2 | 10 | `src/App.vue:487-497`, settings sections `734-745` | Visible help covers Shortcut setup, not everyday journal and record tasks. | Add concise contextual help for adding music, matching a pressing, and account recovery limits. |

### Evidence and run notes

- Detector: completed on `src/App.vue`; 0 findings across 1 scanned file.
- Ignore list: no `.impeccable/critique/ignore.md` was present.
- Review independence: design and detector/browser assessments ran as separate agents and did not share findings.
- Browser: fresh Safari tab and mutation preflight succeeded. App server startup failed with `EPERM` while binding `127.0.0.1:5173`.
- Overlay: Impeccable live-server startup timed out; no overlay or console evidence was available. Stop command reported no running server.
- Visual inspection and alignment measurement were skipped because no app URL was available.
- Trend: first run for this target, no earlier snapshot. Current score: 27/40.

## Resume from here

The saved critique snapshot is `.impeccable/critique/2026-12-26T18-46-50Z__src-app-vue.md`; its 27/40 score is the pre-change baseline. F1–F8 have now been addressed in source. Resume with a rendered review when the app is available at a local URL, then regenerate the critique snapshot against the updated UI. The previous local server attempt could not bind, so those changes have not been visually checked.

## Follow-up implementation progress

Removed the complete Shortcuts tab and its Apple Music share, capture-token, and setup-guide UI from Settings. Previously issued capture tokens and the capture API remain available to existing integrations; new token setup and token management are no longer available in the app. Updated `README.md`, `PRODUCT.md`, and `public/SHORTCUT.md` to make that limitation clear. Disabling an account still revokes its capture tokens.

Started addressing critique items in priority order:

- **F6:** Kept All music / Albums / Songs and Add music in the main toolbar. Moved Hearted, genre, cover size, grid/list, Pick one for me, and Year in Music into a “More” disclosure. Manual record entry keeps artist, title, and notes prominent; pressing metadata and conditions are collapsed unless editing an existing record.
- **F7:** Added operation-specific, user-facing record failure messages, retained form values on failure, and added manual-entry/retry actions when identification or search fails.
- **F3:** Added an Undo action after vinyl record removal. Restoring recreates the record with its details. Signing out clears the pending undo data.
- **F4:** Mobile navigation now displays destination labels with icons, while the header continues to show the current page.
- **F2:** Added an inline explanation that VG+ means Very Good Plus.
- **F1:** Library refreshes now announce “Updating your library…” in a live status region and visually de-emphasize old results until the update completes.
- **F8:** Added concise password recovery guidance on the sign-in page; record identification and manual entry retain their contextual instructions.
- **F5:** Added `/` to focus library search and `N` to open Add music, with a compact keyboard tip inside More.

No tests or build were run. Browser visual verification has not been repeated; the previous attempt to start the local UI server failed with `EPERM`.
