import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { writeFakeCli } from "@t3tools/provider-testing/fakeCli";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { expect } from "vite-plus/test";

import { makePrivateTurn } from "./PrivateTurn.ts";

it.effect.each(["codex", "claudeAgent"] as const)(
  "isolates %s turns and cleans up on success and failure",
  (provider) =>
    Effect.gen(function* () {
      const platform = yield* HostProcess.Platform;
      if (platform !== "linux") return;
      const path = yield* Path.Path;
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "private-fixture-" });
      const target = {
        environmentId: EnvironmentId.make("synthetic"),
        projectId: ProjectId.make("orchard"),
        workspaceRoot: root,
        provider,
      };
      const credentials = path.join(root, provider === "codex" ? "auth.json" : ".credentials.json");
      const auth =
        provider === "codex"
          ? '{"tokens":{"access_token":"fixture-access","id_token":"fixture-id","refresh_token":"must-stay","account_id":"fixture"}}'
          : '{"claudeAiOauth":{"accessToken":"fixture-access","refreshToken":"must-stay"}}';
      yield* fs.writeFileString(credentials, auth);
      const binary = writeFakeCli({
        platform,
        directory: root,
        name: "agent",
        source: `
        import fs from 'node:fs';
        import assert from 'node:assert/strict';
        const text = fs.readFileSync(0,'utf8');
        const { HOME, CODEX_HOME, CLAUDE_CONFIG_DIR, TMPDIR } = process.env;
        assert.match(HOME,/^\\/dev\\/shm\\/t3-private-/);
        assert.equal(HOME,CODEX_HOME ?? CLAUDE_CONFIG_DIR);
        assert(TMPDIR.startsWith(HOME+'/'));
        assert.equal(process.env.UNRELATED,undefined);
        assert(!process.argv.join(' ').includes("orchard request"));
        fs.writeFileSync("home-marker", HOME);
        fs.writeFileSync(HOME+"/log", text);
        if (text === 'fail') {
          console.error("should never escape");
          process.exit(2);
        }
        if (text === "malformed") { console.log("{");process.exit(0); }
        assert.equal(JSON.parse(text).history[0].text,'previous');
        assert.equal(JSON.parse(text).user,'orchard request');
        const send = event => console.log(JSON.stringify(event));
        if (CODEX_HOME) {
          assert(process.argv.includes("--ephemeral") && process.argv.includes("--ignore-user-config"));
          assert(process.argv.includes("workspace-write"));
          const saved = fs.readFileSync(HOME+"/auth.json","utf8");
          assert(saved.includes("fixture-access") && !saved.includes("must-stay"));
          send({type:"item.completed",item:{type:"command_execution",command:"count",aggregated_output:"seven"}});
          send({type:"item.completed",item:{type:"agent_message",text:"pears"}});
          send({type:"turn.completed"});
        } else {
          assert.equal(process.env.CLAUDE_CODE_OAUTH_TOKEN,"fixture-access");
          assert(process.argv.includes("--no-session-persistence") && process.argv.includes("--safe-mode"));
          send({type:"assistant",message:{content:[{type:"tool_use",name:"Read",input:{file_path:"example"}}]}});
          send({type:"user",message:{content:[{type:"tool_result",content:"seven"}]}});
          send({type:"assistant",message:{content:[{type:"text",text:"pears"}]}});
          send({type:"result",subtype:"success",is_error:false});
        }
      `,
      });
      const run = yield* makePrivateTurn({
        provider,
        binary,
        credentials: root,
        environment: {
          PATH: (yield* HostProcess.Environment).PATH,
          UNRELATED: "must not be inherited",
        },
      });
      const history = [{ role: "user", text: "previous" }] as const;
      const result = yield* run({ target, history, prompt: "orchard request" });
      expect(result.at(-1)).toEqual({ kind: "assistant_message", text: "pears" });
      expect(result.some((row) => row.text.includes("seven"))).toBe(true);
      const assertClean = Effect.gen(function* () {
        const home = yield* fs.readFileString(path.join(root, "home-marker"));
        expect(yield* fs.exists(home)).toBe(false);
        expect(yield* fs.readFileString(credentials)).toBe(auth);
      });
      yield* assertClean;
      for (const prompt of ["fail", "malformed"]) {
        expect(yield* Effect.flip(run({ target, history: [], prompt }))).toBe(
          "private_turn_failed",
        );
        yield* assertClean;
      }
      yield* fs.remove(credentials);
      expect(yield* Effect.flip(run({ target, history: [], prompt: "no credential" }))).toBe(
        "private_turn_unavailable",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
);
