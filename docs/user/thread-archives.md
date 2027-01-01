# Private threads

Use the lock beside **New thread** or choose **Private threads** in the command palette **before writing the first message**. Create a passphrase, then choose a project and Codex or Claude Code. Check the host and working folder before sending. This mode runs against the registered project root. It can change project files without an extra confirmation.

**What locking protects.** T3 saves the title, messages and tool activity in an encrypted vault on this device. Private turns bypass T3's normal thread database, search index, notifications, draft store and provider resume history. While locked, the sidebar shows only a generic lock. Titles and search results appear only in the unlocked reader. Closing the reader, hiding the tab or backgrounding the app locks it in that window. Lock other windows separately. Leave the app loaded to read and search offline. Sending again shares the prior conversation, including tool output, with the same host and provider. This uses more tokens than continuing a saved session.

- While signed in, reopen with the same T3 account and device passphrase. Signed-out local use has a separate vault. The account selects and binds the vault in the trusted app. The passphrase provides the secret. An account identifier isn't a second secret against someone who can modify the client. There is no sync, recovery or migration across accounts, profiles, origins or devices.
- Use a trusted client and server over HTTPS or loopback. The host and provider see plaintext during execution. Locking does not remove files, diffs, command effects, provider service records, system audit logs or backups. Host compromise during use, modified client code, crash dumps, swap and memory forensics are outside this protection. A crash can leave temporary files in RAM. Never put a sensitive prompt in a normal thread first.
- Private turns require a Linux host with writable tmpfs at `/dev/shm` and a recent default Codex or Claude Code instance without custom launch arguments. T3 uses the instance's API key or current file-based subscription login. Refresh expired credentials through the regular provider settings. Custom providers, managed credentials, attachments, MCP and background runs are unsupported. Codex uses its workspace sandbox. Claude has file reading, searching and editing tools only.
- Each send starts a fresh CLI and shows the result when it finishes. It has a four-minute deadline and an 8 MiB output limit. A message is limited to 65,536 characters and the context to 2,000 entries and 524,288 characters. Provider limits may be lower. Oversized histories stay readable.
- The prompt is encrypted before dispatch. If you lock or disconnect during a turn, a reply can be missing even if an edit completed. Check the project before retrying. If a reply could not be saved, keep the vault open while retrying the save. **Delete private thread** removes only the device record.

## Save an encrypted copy of a normal thread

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
env -i PATH="$PATH" HOME="$trial/home" T3CODE_DEV_SEED=0 T3CODE_NO_BROWSER=1 T3CODE_ENVIRONMENT_LABEL=Trial \
  vp run dev --no-seed --home-dir "$trial/state"
```

Open the local development URL in that profile. In another shell at the checkout root, set `trial` to the printed directory and run:

```sh
env -i PATH="$PATH" HOME="$trial/home" node apps/server/src/bin.ts thread start \
  --base-dir "$trial/state" --provider devReplay --model showcase \
  --title 'Orchard inventory' "$trial/project" 'Count the pears in our sample data.'
```

Save the Replay thread, lock it and try a wrong passphrase. With the tab still open, switch the browser to offline mode. Unlock the vault, search for `pears`, and check that the title and transcript disappear from the reader when locked. The original thread should remain in the sidebar. Stop the trial runner with Ctrl+C.

### Exercise private mode without a provider account

On Linux, start a separate trial from the checkout root. The following stub accepts only private turns and returns a synthetic answer. It never contacts a provider. T3's normal provider status probe can show an error because the stub does not run a regular session.

```sh
trial=$(mktemp -d)
mkdir -p "$trial/home" "$trial/project" "$trial/state/userdata"
cat > "$trial/agent" <<'AGENT'
#!/bin/sh
case "$HOME" in /dev/shm/t3-private-*) ;; *) exit 1 ;; esac
cat >/dev/null
case " $* " in
  *" --ephemeral "*)
    echo '{"type":"item.completed","item":{"type":"agent_message","text":"Orchard fixture 713"}}'
    echo '{"type":"turn.completed"}' ;;
  *" --no-session-persistence "*)
    echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Orchard fixture 713"}]}}'
    echo '{"type":"result","subtype":"success","is_error":false}' ;;
  *) exit 1 ;;
esac
AGENT
chmod 700 "$trial/agent"
cat > "$trial/state/userdata/settings.json" <<SETTINGS
{"providerInstances":{
  "codex":{"driver":"codex","enabled":true,"config":{"binaryPath":"$trial/agent"}},
  "claudeAgent":{"driver":"claudeAgent","enabled":true,"config":{"binaryPath":"$trial/agent"}}
}}
SETTINGS
printf 'Trial directory: %s\n' "$trial"
env -i PATH="$PATH" HOME="$trial/home" T3CODE_DEV_SEED=0 T3CODE_NO_BROWSER=1 T3CODE_ENVIRONMENT_LABEL=Trial \
  CODEX_API_KEY=synthetic ANTHROPIC_API_KEY=synthetic \
  vp run dev --no-seed --home-dir "$trial/state"
```

Use the development URL in a fresh browser profile. If onboarding appears, choose **Start without an agent**. Open **Projects → Add project → Local folder**, enter the printed trial directory’s `project` subfolder and press Enter. Open the lock and send a unique synthetic message with each provider. Expect “Orchard fixture 713”. Lock and search the ordinary sidebar for your message. Stop the runner with Ctrl+C and keep the tab open. Unlock and search for `713` inside **Private threads**. In another shell, set `trial` to the printed path and run `grep -ralF 'Orchard fixture 713' "$trial/state" "$trial/home"`. Expect no matches. This checks for direct copies of that fixture only.

For automated coverage run `vp test run packages/client-runtime/src/threadVault.test.ts apps/web/src/components/ThreadVaultDialog.browser.test.tsx apps/server/src/provider/PrivateTurn.test.ts apps/server/src/orchestration-v2/http.test.ts`.
