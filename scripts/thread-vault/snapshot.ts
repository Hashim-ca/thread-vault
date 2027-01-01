import * as NodeSqlite from "node:sqlite";
import {
  archiveByteLimit,
  type ThreadArchive,
} from "../../packages/client-runtime/src/threadArchive.ts";

export function readSnapshot(path: string, threadId: string): ThreadArchive {
  const db = new NodeSqlite.DatabaseSync(path, { readOnly: true });
  try {
    db.exec("PRAGMA temp_store = MEMORY; BEGIN");
    const thread = db
      .prepare(`SELECT title FROM orchestration_v2_projection_threads
      WHERE thread_id = ? AND deleted_at IS NULL`)
      .get(threadId);
    if (typeof thread?.title !== "string") throw new Error("Thread unavailable.");
    const entries = [];
    let size = 0;
    // Iterate the whole projection in one read transaction, independent of UI windows and MCP limits.
    const rows = db.prepare(`SELECT type, payload_json FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ? ORDER BY ordinal, turn_item_id`);
    for (const { type, payload_json: json } of rows.iterate(threadId)) {
      if (typeof json !== "string" || typeof type !== "string") throw new Error("Invalid item.");
      size += Buffer.byteLength(json);
      if (size > archiveByteLimit) throw new Error("Thread exceeds 32 MiB.");
      const item: unknown = JSON.parse(json);
      if (
        !item ||
        typeof item !== "object" ||
        !("type" in item) ||
        item.type !== type ||
        !("threadId" in item) ||
        item.threadId !== threadId
      )
        throw new Error("Invalid item.");
      if (type === "assistant_message" || type === "user_message") {
        if (
          !("text" in item) ||
          typeof item.text !== "string" ||
          ("textOmitted" in item && item.textOmitted)
        ) {
          throw new Error("Missing message body.");
        }
        entries.push({ kind: type, text: item.text });
        continue;
      }
      if (type === "command_execution" && "input" in item && typeof item.input === "string") {
        const output =
          "output" in item && typeof item.output === "string" ? "\n" + item.output : "";
        entries.push({ kind: type, text: json, preview: item.input + output });
        continue;
      }
      entries.push({ kind: type, text: json });
    }
    if (!entries.length) throw new Error("Empty timeline.");
    return { title: thread.title, entries };
  } finally {
    db.close();
  }
}
