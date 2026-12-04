D-nide Vault - prototype source

Main file:  D-nide Vault.dc.html  (all screens + app logic)
Also needed: support.js (runtime), android-frame.jsx (phone frame),
             _ds/ (Broadsheet design system), fonts/phosphor-duotone/ (icons)

To run locally, serve this folder over HTTP rather than double-clicking:
  python3 -m http.server 8000
then open http://localhost:8000/D-nide%20Vault.dc.html
(React and Babel load from unpkg.com, so an internet connection is needed.)

Encryption
  Master password -> Argon2id (64 MiB, 3 passes, random salt) -> 256-bit key
  Vault and backup files -> AES-256-GCM, fresh random IV on every save
  The master password and key are never stored; the key is dropped on lock.
  Encrypted vault is kept in the browser's IndexedDB.
  vendor/argon2.umd.min.js is hash-wasm 4.13.0 (MIT, see vendor/hash-wasm-LICENSE).
  Passphrase words: EFF long wordlist (CC BY 3.0).

Cloud backup setup (Google Drive and Dropbox)
  The Connect buttons on the Backup screen open a real sign-in window.
  Each service needs a free app registration once; paste its public ID into cloud-config.js.
  Replace the address below if the app is hosted somewhere other than GitHub Pages.
    Site:          https://dcabreracodepro.github.io
    Redirect URL:  https://dcabreracodepro.github.io/D-Nide/oauth-callback.html
  For local testing also add http://localhost:8000 and http://localhost:8000/oauth-callback.html.

  Google Drive
    1. console.cloud.google.com > create a project > APIs & Services > Library > enable "Google Drive API".
    2. OAuth consent screen: External, add your Google account as a test user,
       scope .../auth/drive.file (D-nide can see only the files it creates).
    3. Credentials > Create credentials > OAuth client ID > Web application.
       Authorized JavaScript origins: the Site above. Authorized redirect URIs: the Redirect URL above.
    4. Copy the Client ID into googleClientId in cloud-config.js.

  Dropbox
    1. dropbox.com/developers/apps > Create app > Scoped access > App folder.
    2. Permissions tab: tick account_info.read, files.metadata.read, files.content.read,
       files.content.write, then Submit.
    3. Settings tab: add the Redirect URL above under OAuth 2 Redirect URIs.
    4. Copy the App key into dropboxAppKey in cloud-config.js. (No app secret is used.)

  What is stored where
    Each service gets one file, "D-nide backup.dnide" (Drive: My Drive; Dropbox: Apps/<app name>),
    replaced on every backup. It is the same AES-256-GCM file as "Save backup file".
    This device remembers which accounts are connected; for Dropbox that includes a refresh token
    so later backups don't need a new sign-in. Disconnect removes it and revokes access.
