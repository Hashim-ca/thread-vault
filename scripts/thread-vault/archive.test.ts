// oxlint-disable effecttsgo/node-builtin-import -- Exercise a real SQLite file through the same read-only entry point as the CLI.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vite-plus/test";

import {
  archiveByteLimit,
  openArchive,
  parseArchive,
  sealArchive,
} from "../../packages/client-runtime/src/threadArchive.ts";
import { readSnapshot } from "./snapshot.ts";

const passphrase = "test orchard passphrase";

function createSnapshotFixture() {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "archive-"));
  const path = NodePath.join(directory, "statev2.sqlite");
  const db = new NodeSqlite.DatabaseSync(path);
  onTestFinished(() => {
    db.close();
    NodeFS.rmSync(directory, { recursive: true });
  });
  db.exec(`
    CREATE TABLE orchestration_v2_projection_threads(
      thread_id TEXT, title TEXT, deleted_at TEXT, created_at TEXT DEFAULT '2026-04-02',
      payload_json TEXT DEFAULT '{}', fork_run_ids_json TEXT
    );
    CREATE TABLE orchestration_v2_projection_runs(
      thread_id TEXT, run_id TEXT, ordinal INTEGER, status TEXT, completed_at TEXT, payload_json TEXT DEFAULT '{}'
    );
    CREATE TABLE orchestration_v2_projection_run_attempts(thread_id TEXT, run_id TEXT, root_node_id TEXT, status TEXT);
    CREATE TABLE orchestration_v2_projection_turn_items(
      turn_item_id TEXT, thread_id TEXT, ordinal INTEGER, type TEXT, payload_json TEXT,
      run_id TEXT, node_id TEXT, status TEXT DEFAULT 'completed', inline_work_output INTEGER DEFAULT 0
    );
    INSERT INTO orchestration_v2_projection_threads(thread_id, title) VALUES ('a', 'Hidden orchard');
  `);
  const add = db.prepare(`INSERT INTO orchestration_v2_projection_turn_items
    (thread_id, turn_item_id, ordinal, type, payload_json, run_id, node_id) VALUES (?, ?, ?, ?, ?, ?, 'node')`);
  function message(
    threadId: string,
    runId: string | null,
    ordinal: number,
    text: string,
    inputIntent = "turn_start",
  ) {
    const item = { threadId, runId, text, inputIntent, type: "user_message" };
    add.run(threadId, text, ordinal, item.type, JSON.stringify(item), runId);
  }
  return { db, path, message };
}

describe("thread archive", () => {
  it("excludes rewound turns, held input and superseded interrupts before reading their bodies", () => {
    const { db, path, message } = createSnapshotFixture();
    db.exec(`
      INSERT INTO orchestration_v2_projection_runs(thread_id, run_id, ordinal, status) VALUES
        ('a','old',1,'rolled_back'), ('a','new',2,'completed'), ('a','held',3,'cancelled');
      INSERT INTO orchestration_v2_projection_run_attempts VALUES ('a','new','node','superseded');
      INSERT INTO orchestration_v2_projection_turn_items(thread_id,run_id,node_id,ordinal,type,payload_json) VALUES
        ('a','new','node',4,'run_interrupt_result','{"threadId":"a","type":"run_interrupt_result"}');
    `);
    message("a", "old", 1, "discarded");
    message("a", "new", 2, "replacement");
    message("a", "held", 3, "never sent", "queued_turn");
    expect(readSnapshot(path, "a").entries.map((item) => item.text)).toEqual(["replacement"]);
    db.exec(`INSERT INTO orchestration_v2_projection_turn_items(thread_id,run_id,ordinal,type,payload_json)
      VALUES ('a','old',5,'command_execution',zeroblob(${archiveByteLimit + 1}))`);
    expect(readSnapshot(path, "a").entries).toHaveLength(1);
  });

  it("keeps only the visible history of each fork through its source run, including empty forks", () => {
    const { db, path, message } = createSnapshotFixture();
    db.exec(`
      INSERT INTO orchestration_v2_projection_runs(thread_id,run_id,ordinal,status,completed_at) VALUES
        ('a','before',1,'rolled_back','2026-04-01'),
        ('a','saved',2,'rolled_back','2026-04-03'),
        ('a','later',3,'completed',NULL),
        ('b','child',1,'completed',NULL), ('b','extra',2,'completed',NULL);
      INSERT INTO orchestration_v2_projection_threads(thread_id,title,payload_json,fork_run_ids_json) VALUES
        ('b','Branch','{"forkedFrom":{"type":"run","threadId":"a","runId":"saved"}}','["saved"]'),
        ('c','Nested','{"forkedFrom":{"type":"run","threadId":"b","runId":"child"}}','["child"]'),
        ('side','Side','{"forkedFrom":{"type":"run","threadId":"a","runId":"saved"},"lineage":{"sideChat":true}}',NULL);
    `);
    message("a", "before", 1, "discarded");
    message("a", "later", 2, "too late");
    message("a", "saved", 3, "inherited");
    message("a", null, 4, "unscoped");
    message("side", null, 1, "only side");
    const history = (id: string) =>
      readSnapshot(path, id).entries.map(({ kind, text }) => (kind === "fork" ? kind : text));
    expect(history("b")).toEqual(["inherited", "fork"]);
    expect(history("c")).toEqual(["inherited", "fork", "fork"]);
    message("b", "child", 1, "middle");
    message("b", "extra", 2, "later middle");
    message("c", null, 1, "local");
    expect(history("c")).toEqual(["inherited", "fork", "middle", "fork", "local"]);
    expect(history("side")).toEqual(["only side"]);
    db.exec(`UPDATE orchestration_v2_projection_threads SET fork_run_ids_json=NULL WHERE thread_id='b';
      UPDATE orchestration_v2_projection_threads SET payload_json='{"historyOrigin":"v1_import"}' WHERE thread_id='a'`);
    expect(history("b")).toEqual(["inherited", "unscoped", "fork", "middle", "later middle"]);
    db.exec(
      "UPDATE orchestration_v2_projection_threads SET fork_run_ids_json='[]' WHERE thread_id='b'",
    );
    expect(history("b")).toEqual(["unscoped", "fork", "middle", "later middle"]);
  });

  it("keeps the full selected timeline private across multiple reader pages", async () => {
    const { db, path } = createSnapshotFixture();
    db.exec(
      "INSERT INTO orchestration_v2_projection_turn_items(thread_id,payload_json) VALUES ('b','unrelated')",
    );
    const insert = db.prepare(
      "INSERT INTO orchestration_v2_projection_turn_items(turn_item_id,thread_id,ordinal,type,payload_json) VALUES (?, 'a', ?, ?, ?)",
    );
    for (let ordinal = 202; ordinal >= 0; ordinal--) {
      const type = ordinal === 0 ? "user_message" : "assistant_message";
      insert.run(
        String(ordinal),
        ordinal,
        type,
        JSON.stringify({
          type,
          threadId: "a",
          text: ordinal === 202 ? "梨".repeat(25000) : `Sample fruit ${ordinal}`,
        }),
      );
    }
    insert.run(
      "tool",
      203,
      "command_execution",
      JSON.stringify({
        threadId: "a",
        type: "command_execution",
        input: "inspect basket",
        output: "six pears",
      }),
    );
    const original = NodeFS.readFileSync(path);
    const archive = readSnapshot(path, "a");
    expect(NodeFS.readFileSync(path)).toEqual(original);
    expect(archive.entries).toHaveLength(204);
    expect(archive.entries[0]?.text).toBe("Sample fruit 0");
    expect(archive.entries[202]?.text).toHaveLength(25000);
    expect(archive.entries[203]?.text).toContain("six pears");
    const sealed = await sealArchive(archive, passphrase);
    for (const marker of [
      archive.title,
      "Sample fruit",
      "inspect basket",
      "six pears",
      passphrase,
    ]) {
      expect(Buffer.from(sealed).includes(marker)).toBe(false);
    }
    expect(await openArchive(sealed, passphrase)).toEqual(archive);
    expect(() => readSnapshot(path, "missing")).toThrow();
    insert.run(
      "bad",
      204,
      "user_message",
      '{"threadId":"a","type":"user_message","textOmitted":true,"text":""}',
    );
    expect(() => readSnapshot(path, "a")).toThrow("Missing message");
  });

  it("rejects wrong passphrases and changes to the version, salt, nonce, body and tag", async () => {
    const archive = { title: "Orchard", entries: [{ kind: "user_message", text: "sample" }] };
    const sealed = await sealArchive(archive, passphrase);
    expect(await sealArchive(archive, passphrase)).not.toEqual(sealed);
    await expect(openArchive(sealed, "incorrect")).rejects.toThrow();
    for (const index of [0, 8, 24, 36, sealed.length - 1]) {
      const altered = sealed.slice();
      altered[index] = altered[index]! ^ 1;
      await expect(openArchive(altered, passphrase)).rejects.toThrow();
    }
    await expect(openArchive(sealed.slice(0, -1), passphrase)).rejects.toThrow();
    await expect(openArchive(new Uint8Array(archiveByteLimit + 1), passphrase)).rejects.toThrow();
    await expect(sealArchive(archive, "short")).rejects.toThrow();
  });

  it("rejects malformed transfers before they become archives", () => {
    for (const json of [
      "{",
      "null",
      "{}",
      '{"title":"x","entries":[]}',
      '{"title":"x","entries":[{"kind":"tool","text":42}]}',
    ]) {
      expect(() => parseArchive(json)).toThrow();
    }
  });
});
