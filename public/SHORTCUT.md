# Existing Mac music capture setup

This guide is for a capture token that was already created. Music Journal no longer provides token setup or management in Settings. Previously configured shortcuts continue to work while their token and account remain active. Disabling the account revokes all of its capture tokens.

1. Use the capture token you already created. If you no longer have it, this guide cannot create a replacement.
2. Open **Keychain Access** on your Mac and choose File → New Password Item. Set **Keychain Item Name** to `music-journal-capture`, **Account Name** to your macOS short username (the output of `whoami` in Terminal), and **Password** to the token. Use your login keychain. Do not put the token in the Shortcut itself.
3. Save `capture-music.sh` to a permanent location, for example `~/Scripts/capture-music.sh`. In Terminal run `chmod +x ~/Scripts/capture-music.sh`.
4. Open Shortcuts and create a new Shortcut named “Save to Music Journal”. Add a **Run Shell Script** action using `/bin/bash` with:

   ```sh
   "$HOME/Scripts/capture-music.sh" https://YOUR-JOURNAL.workers.dev
   ```

   Replace the URL with your journal's URL. To capture a song rather than an album, add `song` as the second argument.
5. Add **Show Result** to display the capture response. Pin the Shortcut in the menu bar or assign a keyboard shortcut.
6. Start playback in the Music app and run the Shortcut. Allow Shortcuts to control Music and access the Keychain item if macOS asks. The saved entry will appear after refreshing your library.

The capture token only allows `POST /api/capture`; it cannot read your library or change existing notes. Duplicate saves return the original entry without changing notes or timestamps. Disabling the account revokes all of its capture tokens.

## Troubleshooting

- **Music isn't playing / missing metadata:** start a track with an album and artist, or use manual entry in the journal.
- **401:** the token was revoked, the account is disabled, or the Keychain password was copied incorrectly. Create a new token and update the Keychain item.
- **403 or HTML response:** check that the URL points to your own Worker, without a path suffix.
- **No artwork:** capture still saves successfully when the catalog is unavailable or an exact album/artist match cannot be found. Use the editor's Artwork & links fields afterward.
- **Keychain prompt:** grant access only to the command you're intentionally running; don't paste the token into chat or source control.

The script uses the built-in `osascript`, `security`, and `curl` tools. Its Music automation must be tested on your Mac with Music playing; automated web tests do not exercise macOS permissions. For local testing use `http://127.0.0.1:5173`.
