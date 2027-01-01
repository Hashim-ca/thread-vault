// oxlint-disable effecttsgo/node-builtin-import -- Keep the selected timeline in a pipe to age and create only an exclusive ciphertext file.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import { archiveByteLimit } from "../../packages/client-runtime/src/threadArchive.ts";
import { readSnapshot } from "./snapshot.ts";

const [database, thread, recipient, output] = process.argv.slice(2);
if (
  !database ||
  !thread ||
  !recipient?.startsWith("age1") ||
  !output ||
  process.argv.length !== 6
) {
  process.stderr.write(
    "Expected SQLite path, thread ID, age public recipient and unused output path.\n",
  );
  process.exit(1);
}

try {
  const input = JSON.stringify(readSnapshot(database, thread));
  if (Buffer.byteLength(input) > archiveByteLimit) throw new Error("Transfer too large.");
  const encrypted = NodeChildProcess.execFileSync("age", ["-r", recipient], {
    input,
    maxBuffer: archiveByteLimit + 65536,
    stdio: ["pipe", "pipe", "ignore"],
  });
  NodeFS.writeFileSync(output, encrypted, { flag: "wx", mode: 0o600, flush: true });
} catch {
  process.stderr.write(
    "Transfer failed. Check age, recipient, snapshot, size and unused destination.\n",
  );
  process.exitCode = 1;
}
