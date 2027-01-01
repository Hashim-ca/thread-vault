// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect FileSystem does not expose the filesystem type.
import * as NodeFSP from "node:fs/promises";

import type { PrivateTurnInput, PrivateTurnResult } from "@t3tools/contracts/environmentHttp";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { readAccessToken } from "./claudeResetCredits.ts";

const unavailable = "private_turn_unavailable" as const;
const failed = "private_turn_failed" as const;
const tmpfs = 0x01021994;
const codexArgs = [
  "exec",
  "--json",
  "--ephemeral",
  "--ignore-user-config",
  "--no-read-memories",
  "--no-subagents",
  "--web-search",
  "disabled",
  "--skip-git-repo-check",
  "--sandbox",
  "workspace-write",
  "-c",
  "features.hooks=false",
  "-c",
  "features.shell_snapshot=false",
  "-c",
  'history.persistence="none"',
  "-c",
  "sandbox_workspace_write.exclude_slash_tmp=true",
  "-",
];
const claudeArgs = [
  "--print",
  "--no-session-persistence",
  "--safe-mode",
  "--setting-sources",
  "",
  "--strict-mcp-config",
  "--disable-slash-commands",
  "--tools",
  "Read,Write,Edit,Glob,Grep",
  "--permission-mode",
  "acceptEdits",
  "--output-format",
  "stream-json",
  "--verbose",
];

const CodexAuth = Schema.fromJsonString(
  Schema.Struct({
    OPENAI_API_KEY: Schema.optional(Schema.NullOr(Schema.String)),
    tokens: Schema.optional(
      Schema.NullOr(
        Schema.Struct({
          access_token: Schema.NonEmptyString,
          id_token: Schema.NonEmptyString,
          account_id: Schema.NonEmptyString,
        }),
      ),
    ),
    last_refresh: Schema.optional(Schema.String),
  }),
);

const decodeAuth = Schema.decodeEffect(CodexAuth);
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const providerEnvironment = Effect.fnUntraced(function* (
  provider: PrivateTurnInput["target"]["provider"],
  env: NodeJS.ProcessEnv,
  credentials: string,
  home: string,
) {
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const tmp = path.join(home, "tmp");
  yield* fs.makeDirectory(tmp);
  const base = {
    PATH: env.PATH,
    HOME: home,
    TMPDIR: tmp,
    LANG: "C.UTF-8",
    SHELL: "/bin/bash",
  };
  if (provider === "claudeAgent") {
    const key = env.ANTHROPIC_API_KEY;
    const token = key
      ? undefined
      : env.CLAUDE_CODE_OAUTH_TOKEN || (yield* readAccessToken(credentials));
    if (!key && !token) return yield* Effect.fail(unavailable);
    return {
      ...base,
      CLAUDE_CONFIG_DIR: home,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
      DISABLE_AUTOUPDATER: "1",
      ...(key ? { ANTHROPIC_API_KEY: key } : { CLAUDE_CODE_OAUTH_TOKEN: token }),
    };
  }
  const codex = { ...base, CODEX_HOME: home };
  const apiKey = env.CODEX_API_KEY || env.OPENAI_API_KEY;
  if (apiKey) return { ...codex, CODEX_API_KEY: apiKey };
  const raw = yield* fs.readFileString(path.join(credentials, "auth.json"));
  const auth = yield* decodeAuth(raw);
  if (auth.OPENAI_API_KEY) return { ...codex, CODEX_API_KEY: auth.OPENAI_API_KEY };
  if (!auth.tokens) return yield* Effect.fail(unavailable);
  // Never rotate a subscription's refresh token from a disposable home.
  yield* fs.writeFileString(
    path.join(home, "auth.json"),
    yield* encodeJson({
      auth_mode: "chatgpt",
      tokens: { ...auth.tokens, refresh_token: "" },
      last_refresh: auth.last_refresh,
    }),
    { mode: 0o600 },
  );
  return codex;
});

const decodeEvent = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

function readEvents(stdout: ChildProcessSpawner.ChildProcessHandle["stdout"], codex: boolean) {
  let bytes = 0;
  let complete = false;
  const entries: Array<PrivateTurnResult[number]> = [];
  return stdout.pipe(
    Stream.mapEffect((chunk) => {
      bytes += chunk.length;
      return bytes > 8 * 1024 * 1024 ? Effect.fail(failed) : Effect.succeed(chunk);
    }),
    Stream.decodeText(),
    Stream.splitLines,
    Stream.filter((line) => line.length > 0),
    Stream.mapEffect((line) => decodeEvent(line)),
    Stream.runForEach((event) => {
      if (codex) {
        if (event.type === "turn.completed") complete = true;
        const item = event.item;
        if (event.type === "item.completed" && Predicate.isObject(item)) {
          if (item.type === "agent_message" && typeof item.text === "string") {
            entries.push({ kind: "assistant_message", text: item.text });
          } else if (item.type === "command_execution" && typeof item.command === "string") {
            const status =
              typeof item.exit_code === "number" ? "exit " + item.exit_code : item.status;
            entries.push({
              kind: item.type,
              text: [item.command, item.aggregated_output, status].filter(Boolean).join("\n"),
            });
          } else if (item.type === "file_change") {
            entries.push({ kind: item.type, text: JSON.stringify(item, null, 2) });
          } else if (item.type !== "reasoning" && item.type !== "error") {
            entries.push({ kind: "dynamic_tool", text: JSON.stringify(item, null, 2) });
          }
        }
      } else {
        if (event.type === "result") complete = event.subtype === "success" && !event.is_error;
        const message = event.message;
        if (
          (event.type === "user" || event.type === "assistant") &&
          Predicate.isObject(message) &&
          Array.isArray(message.content)
        ) {
          for (const block of message.content) {
            if (!Predicate.isObject(block)) continue;
            if (
              block.type === "text" &&
              event.type === "assistant" &&
              typeof block.text === "string"
            ) {
              entries.push({ kind: "assistant_message", text: block.text });
            }
            if (block.type === "tool_use" && typeof block.name === "string") {
              entries.push({
                kind: "dynamic_tool",
                text: [block.name, JSON.stringify(block.input, null, 2)].join("\n"),
              });
            }
            if (block.type === "tool_result") {
              const content =
                typeof block.content === "string"
                  ? block.content
                  : JSON.stringify(block.content, null, 2);
              entries.push({
                kind: "dynamic_tool",
                text: (block.is_error ? "Error\n" : "") + content,
              });
            }
          }
        }
      }
      return Effect.void;
    }),
    Effect.flatMap(() =>
      complete && entries.some((entry) => entry.kind === "assistant_message")
        ? Effect.succeed(entries)
        : Effect.fail(failed),
    ),
  );
}

export const makePrivateTurn = Effect.fn("PrivateTurn.make")(function* (config: {
  provider: PrivateTurnInput["target"]["provider"];
  binary: string;
  credentials: string;
  environment: NodeJS.ProcessEnv;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const run: NonNullable<ProviderInstance["privateTurn"]> = Effect.fnUntraced(
    function* (input: PrivateTurnInput) {
      if (platform !== "linux" || input.target.provider !== config.provider)
        return yield* Effect.fail(unavailable);
      const volume = yield* Effect.tryPromise({
        try: () => NodeFSP.statfs("/dev/shm"),
        catch: () => unavailable,
      });
      if (volume.type !== tmpfs) return yield* Effect.fail(unavailable);
      const home = yield* fs.makeTempDirectoryScoped({
        directory: "/dev/shm",
        prefix: "t3-private-",
      });
      const env = yield* providerEnvironment(
        config.provider,
        config.environment,
        config.credentials,
        home,
      ).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.mapError(() => unavailable),
      );
      const codex = config.provider === "codex";
      // Keep prior tool output at user privilege. Never put transcript text in argv or a system prompt.
      const prompt = input.history.length
        ? yield* encodeJson({ history: input.history, user: input.prompt })
        : input.prompt;
      const child = yield* spawner.spawn(
        ChildProcess.make(
          config.binary || (codex ? "codex" : "claude"),
          codex ? codexArgs : claudeArgs,
          {
            cwd: input.target.workspaceRoot,
            env,
            extendEnv: false,
            stdin: { stream: Stream.encodeText(Stream.make(prompt)) },
            stderr: "ignore",
            forceKillAfter: "1 second",
          },
        ),
      );
      const [entries, code] = yield* Effect.all([readEvents(child.stdout, codex), child.exitCode], {
        concurrency: "unbounded",
      });
      if (code !== 0) return yield* Effect.fail(failed);
      return entries;
    },
    Effect.timeout("4 minutes"),
    Effect.scoped,
    Effect.mapError((error) => (error === unavailable ? unavailable : failed)),
  );
  return run;
});
