// oxlint-disable effecttsgo/node-builtin-import -- Exercise a real SQLite file through the same read-only entry point as the CLI.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { describe, expect, it } from "vite-plus/test";

import {
  archiveByteLimit,
  openArchive,
  parseArchive,
  sealArchive,
} from "../../packages/client-runtime/src/threadArchive.ts";
import { readSnapshot } from "./snapshot.ts";

const passphrase = "test orchard passphrase";

describe("thread archive", () => {
  it("keeps the full selected timeline private across multiple reader pages", async () => {
    const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "archive-"));
    const path = NodePath.join(directory, "statev2.sqlite");
    const db = new NodeSqlite.DatabaseSync(path);
    try {
      db.exec(`
        CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT, title TEXT, deleted_at TEXT);
        CREATE TABLE orchestration_v2_projection_turn_items(
          turn_item_id TEXT, thread_id TEXT, ordinal INTEGER, type TEXT, payload_json TEXT
        );
        INSERT INTO orchestration_v2_projection_threads VALUES ('a', 'Hidden orchard', NULL);
        INSERT INTO orchestration_v2_projection_turn_items VALUES ('b', 'b', 0, 'other', 'unrelated');
      `);
      const insert = db.prepare(
        "INSERT INTO orchestration_v2_projection_turn_items VALUES (?, 'a', ?, ?, ?)",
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
    } finally {
      db.close();
      NodeFS.rmSync(directory, { recursive: true });
    }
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
