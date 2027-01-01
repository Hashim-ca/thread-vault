# Save an encrypted copy of a thread

Choose **Save encrypted copy** from the thread menu or command palette while connected. The first save creates a vault. Choose a unique passphrase of at least 12 characters and keep it somewhere safe. Later saves use the same passphrase and add separate snapshots, including when you save the same thread again.

**Only the saved copy is encrypted.** The original thread, sidebar previews, search results, provider history, logs and backups retain their existing access rules. Saving a copy never deletes or hides the original.

## Read offline

Use HTTPS or localhost in a browser. In a loaded client, open **Settings → Archive → Encrypted copies** or search for **Encrypted copies** in the command palette. Unlock the vault to search titles and transcript text. Open a copy to search within it. **All copies** returns to the list. You can disconnect from the thread's environment after saving. A browser still needs the web app loaded, so keep the tab open before going offline.

Choose **Lock** when finished. Closing the reader, hiding the browser tab or backgrounding the app also locks it. **Remove copy** asks for confirmation and only affects that snapshot. Removing the last copy leaves the vault and its passphrase in place.

## Limits

- Each app installation or browser profile and origin has its own vault. There is no T3 sync, recovery or export. Clearing app or site data, storage eviction or losing the passphrase can make copies unrecoverable. Device backups may include encrypted data.
- A copy captures the text and tool activity returned by the authenticated transcript API at save time. It includes earlier visible turns, attachment names and any output the provider retained. It excludes attachment bytes, external files, other threads and later edits. Some tools display structured text. Links, images and commands are inert.
- The vault holds up to 32 MiB of transcript data before encryption. Each save or removal rewrites the encrypted vault. Large histories may take time, especially on mobile. A failure to fetch the transcript, a full vault or a conflicting save leaves the previous copy in place.
- Use a trusted client and device. The vault protects stored copies at rest. Its existence and size are visible. An unlocked client, malicious app code, browser extensions, screenshots or a compromised device can expose the contents. Locking drops the reader's references to decrypted data and keys. It cannot guarantee memory erasure.

## Try it with synthetic data

From a checkout with dependencies installed, use a fresh browser profile and a temporary development home. These commands use the built-in Replay provider. Keep the development runner in the foreground.

```sh
trial=$(mktemp -d)
mkdir "$trial/home" "$trial/project"
printf 'Trial directory: %s\n' "$trial"
env -i PATH="$PATH" HOME="$trial/home" T3CODE_DEV_SEED=0 T3CODE_ENVIRONMENT_LABEL=Trial \
  vp run dev --no-seed --home-dir "$trial/state"
```

Open the local development URL in that profile. In another shell at the checkout root, set `trial` to the printed directory and run:

```sh
env -i PATH="$PATH" HOME="$trial/home" node apps/server/src/bin.ts thread start \
  --base-dir "$trial/state" --provider devReplay --model showcase \
  --title 'Orchard inventory' "$trial/project" 'Count the pears in our sample data.'
```

Save the Replay thread, lock it and try a wrong passphrase. With the tab still open, switch the browser to offline mode. Unlock the vault, search for `pears`, and check that the title and transcript disappear from the reader when locked. The original thread should remain in the sidebar. Stop the trial runner with Ctrl+C.
