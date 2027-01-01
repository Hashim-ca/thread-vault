# Read an encrypted thread archive offline

This fork includes a standalone command-line exporter and browser reader. Run the exporter on a trusted computer with Node 24 and a reviewed checkout (`vp i`). Use a private terminal outside any recorded agent session. Build the reader yourself. Opening a reader supplied with an untrusted archive could expose your passphrase.

**Only the copy is protected.** T3 still has the original title, messages, tools, search indexes and previews. Provider logs, backups, linked threads and files are unaffected. Nothing is deleted. The exporter reads one thread's visible v2 timeline in a single read transaction. Conversation forks include inherited history through the fork point, even if the source is later rewound. Side chats keep only their own timeline. Missing source data or a missing fork boundary stops the export. It includes message text and stored activity, which can include sensitive tool arguments and results. It skips attachment files, external output files and unrelated timelines. Stored previews can already be truncated. Wait until the turn finishes. This is a reading copy, unsuitable for restoring a workspace.

## Try it without starting T3

From the checkout root in a POSIX shell, make a disposable synthetic database and build a standalone reader. Keep the trial directory outside the checkout.

```sh
trial=$(mktemp -d)
root=$PWD
(cd "$trial" && node "$root/scripts/thread-vault/build-reader.ts")
node --input-type=module - "$trial/sample.sqlite" <<'JS'
import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync(process.argv[2]);
db.exec(`
  CREATE TABLE orchestration_v2_projection_threads(thread_id, title, deleted_at, created_at, payload_json DEFAULT '{}', fork_run_ids_json);
  CREATE TABLE orchestration_v2_projection_runs(thread_id, run_id, ordinal, status, completed_at, payload_json);
  CREATE TABLE orchestration_v2_projection_run_attempts(thread_id, run_id, root_node_id, status);
  CREATE TABLE orchestration_v2_projection_turn_items(turn_item_id, thread_id, ordinal, type, payload_json, run_id, node_id, status, inline_work_output DEFAULT 0);
  INSERT INTO orchestration_v2_projection_threads(thread_id,title,deleted_at) VALUES ('sample', 'Orchard inventory', NULL);
`);
const add = db.prepare("INSERT INTO orchestration_v2_projection_turn_items(turn_item_id,thread_id,ordinal,type,payload_json) VALUES (?, 'sample', ?, ?, ?)");
for (const [index, item] of [
  {type: "user_message", text: "Which trees are ready to harvest?"},
  {type: "command_execution", input: "inventory --row south", output: "18 baskets"},
  {type: "assistant_message", text: "The south row is ready."},
].entries()) {
  add.run(index, index, item.type, JSON.stringify({...item, threadId: "sample"}));
}
db.close();
JS
node scripts/thread-vault/export.ts "$trial/sample.sqlite" sample "$trial/copy.vault"
printf '%s\n' "$trial"
```

Enter a long, unique passphrase twice (minimum 12 characters). Open `thread-reader.html` from that directory in a trusted browser with Web Crypto available on local files. Select `copy.vault`, unlock and search for `baskets`. **Lock**, Escape or hiding the tab clears the reader. Reopen the file to verify it. Keep the trusted reader and encrypted copy somewhere safe. There is no recovery mechanism.

## Export one thread

Use the same export command with the path to an authorized, consistent `statev2.sqlite`, the thread ID and an unused output path. Avoid copying just the main file from a running SQLite database since uncheckpointed data can be missing. Use a neutral output name. The shell can record paths and IDs. The tool rejects oversized exports (32 MiB for source payloads and final archive), missing message bodies and existing destinations. Check the count and read the result before relying on it.

### Without SSH

Use the `age` executable on both devices. In a protected directory on your trusted device, run `age-keygen -o identity.txt`. Keep that private file local. Send only the public `age1…` recipient printed by `age-keygen -y identity.txt`. Verify the recipient on the remote host. Anyone with this identity can read the encrypted transfer.

On the host with the database, run from the reviewed checkout with Node 24. Use an unused destination in a private directory.

```sh
node scripts/thread-vault/send.ts "$database" "$thread_id" "$recipient" transfer.age
```

Copy only `transfer.age` back through an authenticated file channel and verify its origin. Anyone knowing the public recipient can create a transfer. From the local checkout, run the following with paths to your identity and transfer.

```sh
node scripts/thread-vault/export.ts --age identity.txt transfer.age copy.vault
```

The transfer is decrypted in memory. The archive passphrase stays local. The transfer and identity remain on disk until you manage them yourself.

### With SSH

Append a trusted SSH config alias to the local export command. It requires a verified host key, noninteractive authentication and Node 24 available as `node` on the remote PATH. Use an absolute database path on the remote host. The local command streams the read helper over SSH and receives only the selected timeline. Use a direct private connection without session recording.

```sh
node scripts/thread-vault/export.ts "$remote_database" "$thread_id" copy.vault "$alias"
```

## Limits

The archive uses Web Crypto AES-256-GCM with a random 12-byte nonce and PBKDF2-SHA-256 with 600,000 iterations and a fresh 16-byte salt. File size, name and timestamps remain visible. A copied archive allows offline passphrase guesses. The reader has no network dependency, account, server sync or search index. Locking removes displayed content and drops references. It cannot guarantee memory erasure or protect against a compromised device, browser extensions, screenshots, password managers, swap or crash dumps.
