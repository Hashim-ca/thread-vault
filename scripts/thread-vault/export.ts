// oxlint-disable effecttsgo/node-builtin-import -- Bound SSH output in memory and create the archive exclusively with owner-only permissions.
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Prompt from "effect/cli/Prompt";
import { buildSync } from "esbuild";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import {
  archiveByteLimit,
  parseArchive,
  sealArchive,
} from "../../packages/client-runtime/src/threadArchive.ts";
import { readSnapshot } from "./snapshot.ts";

function usage(): never {
  process.stderr.write(
    "Run in a terminal with DATABASE THREAD OUTPUT [SSH_ALIAS] or --age IDENTITY INPUT OUTPUT.\n",
  );
  process.exit(1);
}

function readSource(args: string[]) {
  if (!process.stdin.isTTY || !process.stdout.isTTY || args.length > 4) usage();
  if (args[0] === "--age") {
    const [, identity, input, output] = args;
    if (!identity || !input || !output) usage();
    const json = NodeChildProcess.execFileSync("age", ["-d", "-i", identity, "--", input], {
      encoding: "utf8",
      maxBuffer: archiveByteLimit,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return { snapshot: parseArchive(json), output };
  }
  const [database, thread, output, host] = args;
  if (
    !database ||
    !thread ||
    !output ||
    (host !== undefined && !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(host))
  )
    usage();
  return {
    snapshot: host ? remoteSnapshot(host, database, thread) : readSnapshot(database, thread),
    output,
  };
}

process.stdout.write(
  "Only the exported timeline copy is protected. Originals, search indexes and provider logs remain. Attachment files and external tool output are excluded.\n",
);
const ask = (message: string) =>
  Prompt.run(Prompt.Hidden({ message })).pipe(
    Effect.provide(NodeServices.layer),
    Effect.runPromise,
  );

function remoteSnapshot(alias: string, path: string, id: string) {
  // Send the read-only helper and arguments over stdin. Only a fixed command reaches the remote shell.
  const bundle = buildSync({
    stdin: {
      contents: `import {readSnapshot} from "./snapshot.ts";
        process.stdout.write(JSON.stringify(readSnapshot(${JSON.stringify(path)}, ${JSON.stringify(id)})));`,
      resolveDir: import.meta.dirname,
    },
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
  });
  const result = NodeChildProcess.execFileSync(
    "ssh",
    [
      "-T",
      "-o",
      "BatchMode=yes",
      "-o",
      "StrictHostKeyChecking=yes",
      alias,
      "node --input-type=module",
    ],
    {
      input: bundle.outputFiles[0]!.contents,
      maxBuffer: archiveByteLimit,
      stdio: ["pipe", "pipe", "ignore"],
    },
  );
  return parseArchive(new TextDecoder("utf-8", { fatal: true }).decode(result));
}

try {
  const { snapshot, output } = readSource(process.argv.slice(2));
  const password = Redacted.value(await ask("Strong passphrase (12+ characters, no recovery)"));
  if (password.length < 12 || password !== Redacted.value(await ask("Repeat passphrase"))) {
    process.stderr.write("Passphrases must match and contain at least 12 characters.");
    process.exitCode = 1;
  } else {
    const bytes = await sealArchive(snapshot, password);
    await NodeFSP.writeFile(output, bytes, { flag: "wx", mode: 0o600, flush: true });
    process.stdout.write(
      `Wrote ${snapshot.entries.length} timeline items. Verify the archive in the offline reader.\n`,
    );
  }
} catch {
  // SQLite and JSON errors may contain private source text.
  process.stderr.write(
    "Export failed. Check the snapshot, thread ID, 32 MiB limit and unused destination. Discard any incomplete output.\n",
  );
  process.exitCode = 1;
}
