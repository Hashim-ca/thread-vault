import * as NodeSqlite from "node:sqlite";
import {
  archiveByteLimit,
  type ThreadArchive,
} from "../../packages/client-runtime/src/threadArchive.ts";
import {
  createInheritedTurnItemVisibility,
  createOrchestrationV2TurnItemVisibility,
} from "../../packages/shared/src/orchestrationV2Timeline.ts";

type Timeline = Parameters<typeof createOrchestrationV2TurnItemVisibility>[0];
type Run = Timeline["runs"][number] & { ordinal: number; rolledBackBeforeFork: number };
type Item = Timeline["items"][number] & { rowid: number };
type Boundary = { runId: string; createdAt: string; members: ReadonlySet<string> | null };

function forkMembers(json: NodeSqlite.SQLOutputValue | undefined) {
  if (json === null) return null;
  const members: unknown = typeof json === "string" ? JSON.parse(json) : undefined;
  if (!Array.isArray(members) || !members.every((id) => typeof id === "string")) {
    throw new Error("Invalid fork membership.");
  }
  return new Set<string>(members);
}

export function readSnapshot(path: string, threadId: string): ThreadArchive {
  const db = new NodeSqlite.DatabaseSync(path, { readOnly: true });
  try {
    db.exec("PRAGMA temp_store = MEMORY; BEGIN");
    const entries: Array<ThreadArchive["entries"][number]> = [];
    let size = 0;
    const seen = new Set<string>();
    const readBody = db.prepare(
      "SELECT payload_json FROM orchestration_v2_projection_turn_items WHERE rowid = ?",
    );

    function appendTimeline(id: string, boundary?: Boundary): string {
      if (seen.has(id)) throw new Error("Circular fork history.");
      seen.add(id);
      const thread = db
        .prepare(`SELECT title, created_at, fork_run_ids_json,
          json_extract(payload_json, '$.historyOrigin') AS origin,
          json_extract(payload_json, '$.lineage.sideChat') AS side_chat,
          json_extract(payload_json, '$.forkedFrom.type') AS fork_type,
          json_extract(payload_json, '$.forkedFrom.threadId') AS source,
          json_extract(payload_json, '$.forkedFrom.runId') AS source_run
        FROM orchestration_v2_projection_threads WHERE thread_id = ? AND deleted_at IS NULL`)
        .get(id);
      if (typeof thread?.title !== "string") throw new Error("Thread unavailable.");
      if (thread.fork_type === "run" && thread.side_chat !== 1) {
        if (
          typeof thread.source !== "string" ||
          typeof thread.source_run !== "string" ||
          typeof thread.created_at !== "string"
        ) {
          throw new Error("Invalid fork source.");
        }
        appendTimeline(thread.source, {
          runId: thread.source_run,
          createdAt: thread.created_at,
          members: forkMembers(thread.fork_run_ids_json),
        });
        entries.push({ kind: "fork", text: "Forked from conversation" });
      }

      const runs = db
        .prepare(`SELECT run_id AS id, status, ordinal,
          CASE WHEN status IN ('cancelled', 'rolled_back') THEN json_extract(payload_json, '$.startedAt') END AS startedAt,
          status = 'rolled_back' AND julianday(completed_at) < julianday(?) AS rolledBackBeforeFork
        FROM orchestration_v2_projection_runs WHERE thread_id = ?`)
        .all(boundary?.createdAt ?? null, id) as Run[];
      const attempts = db
        .prepare(`SELECT run_id AS runId, root_node_id AS rootNodeId, status
        FROM orchestration_v2_projection_run_attempts WHERE thread_id = ?`)
        .all(id) as Timeline["attempts"][number][];
      const items = db
        .prepare(`SELECT rowid, type, run_id AS runId, node_id AS nodeId, status,
          CASE WHEN type = 'user_message' THEN json_extract(payload_json, '$.inputIntent') END AS inputIntent
        FROM orchestration_v2_projection_turn_items WHERE thread_id = ? AND inline_work_output >= 0
        ORDER BY ordinal, turn_item_id`)
        .all(id) as Item[];
      const visible = (
        boundary ? createInheritedTurnItemVisibility : createOrchestrationV2TurnItemVisibility
      )({ runs, attempts, items });
      let inherited: Set<string> | undefined;
      if (boundary) {
        const cutoff = runs.find((run) => run.id === boundary.runId);
        if (!cutoff) throw new Error("Missing fork boundary.");
        // Only forks predating stored membership infer it from rollback timestamps.
        inherited = new Set(
          runs
            .filter(
              (run) =>
                run.ordinal <= cutoff.ordinal &&
                (boundary.members?.has(run.id) ?? !run.rolledBackBeforeFork),
            )
            .map((run) => run.id),
        );
      }
      for (const row of items) {
        if (!visible(row)) continue;
        if (
          inherited &&
          (row.runId === null ? thread.origin !== "v1_import" : !inherited.has(row.runId))
        )
          continue;
        const json = readBody.get(row.rowid)?.payload_json;
        const type = row.type;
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
          item.threadId !== id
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
      return thread.title;
    }
    const title = appendTimeline(threadId);
    if (!entries.length) throw new Error("Empty timeline.");
    return { title, entries };
  } finally {
    db.close();
  }
}
