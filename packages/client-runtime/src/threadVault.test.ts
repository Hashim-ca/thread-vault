import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Base64 from "effect/encoding/Base64";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";

import { createThreadVault, vaultPage, webVaultCrypto } from "./threadVault.ts";
import { mobileVaultCrypto, mobileVaultFiles } from "./threadVaultMobile.ts";

const passphrase = "eight red poires fraîches";
const target = {
  environmentId: EnvironmentId.make("orchard"),
  projectId: ProjectId.make("orchard-project"),
  workspaceRoot: "/synthetic/trees",
  provider: "codex",
} as const;
const reply = AsyncResult.success([
  { kind: "command_execution", text: "synthetic tool output" },
  { kind: "assistant_message", text: "seven pears" },
] as const);
const privateRun = () => vi.fn(async () => reply);

function memory(initial: string | null = null) {
  let stored = initial;
  return mobileVaultFiles(
    async () => stored,
    async (_, value) => {
      stored = value;
    },
  )("private-local.enc");
}

it("never sends or overwrites data on a wrong password or tampered vault", async () => {
  const storage = memory();
  const run = privateRun();
  const original = createThreadVault(storage, webVaultCrypto, null, run);
  await original.start();
  await original.unlock("short", "short");
  expect(original.read().error).toBe("invalid");
  await original.unlock(passphrase, "mismatch");
  expect(await storage.read()).toBeNull();
  await original.unlock(passphrase, passphrase);
  original.lock();
  const value = await storage.read();
  if (value === null) throw new Error("No vault saved.");
  const [version, salt, iv, body] = value.split(".");
  const flip = (text: string) => (text.startsWith("A") ? "B" : "A") + text.slice(1);
  for (const [stored, password] of [
    [value, "wrong password"],
    ["", passphrase],
    ["T3VAULT2." + salt + "." + iv + "." + body, passphrase],
    [[version, flip(salt!), iv, body].join("."), passphrase],
    [[version, salt, flip(iv!), body].join("."), passphrase],
    [[version, salt, iv, flip(body!)].join("."), passphrase],
    [value.slice(0, -10), passphrase],
    [value + ".extra", passphrase],
  ] as const) {
    const copy = memory(stored);
    const vault = createThreadVault(copy, webVaultCrypto, null, run);
    await vault.start();
    await vault.unlock(password, "");
    expect(vault.read()).toMatchObject({ phase: "locked", error: "failed", threads: [] });
    expect(await copy.read()).toBe(stored);
  }
  expect(run).not.toHaveBeenCalled();
});

it("rejects malformed authenticated content", async () => {
  const salt = webVaultCrypto.random(16);
  const iv = webVaultCrypto.random(12);
  const key = await webVaultCrypto.derive(
    passphrase,
    new Uint8Array([...salt, ...new TextEncoder().encode("private-local")]),
  );
  const body = await key.encrypt(
    iv,
    new TextEncoder().encode('[{"title":"canary","entries":null}]'),
  );
  const storage = memory(
    ["T3VAULT1", Base64.encode(salt), Base64.encode(iv), Base64.encode(body)].join("."),
  );
  const vault = createThreadVault(storage, webVaultCrypto, null, privateRun());
  await vault.start();
  await vault.unlock(passphrase, "");
  expect(vault.read()).toMatchObject({ phase: "locked", error: "failed", threads: [] });
});

it("binds live turns to the original account and restores context only on a new send", async () => {
  const storage = memory();
  const run = privateRun();
  const vault = createThreadVault(storage, webVaultCrypto, "account-a", run);
  await vault.start();
  await vault.unlock(passphrase, passphrase);
  vault.compose(target);
  vault.setPrompt("Count the orchard");
  await vault.send();
  expect(run).toHaveBeenCalledExactlyOnceWith(
    {
      environmentId: target.environmentId,
      input: { target, history: [], prompt: "Count the orchard" },
    },
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
  const encrypted = await storage.read();
  for (const marker of [
    "Count the orchard",
    "seven pears",
    "synthetic tool output",
    target.workspaceRoot,
    passphrase,
    "account-a",
  ]) {
    expect(encrypted).not.toContain(marker);
  }
  vault.search("pears");
  vault.lock();
  expect(JSON.stringify(vault.read())).not.toMatch(/pears|synthetic|orchard/);
  for (const accountId of [null, "account-b"]) {
    const other = createThreadVault(storage, webVaultCrypto, accountId, run);
    await other.start();
    await other.unlock(passphrase, "");
    expect(other.read()).toMatchObject({ phase: "locked", error: "failed", threads: [] });
  }
  await vault.start();
  await vault.unlock(passphrase, "");
  vault.search("tool output");
  expect(vaultPage(vault.read()).rows).toMatchObject([{ title: "Count the orchard" }]);
  vault.select(0);
  expect(run).toHaveBeenCalledTimes(1);
  vault.setPrompt("Which fruit?");
  await vault.send();
  expect(run).toHaveBeenLastCalledWith(
    {
      environmentId: target.environmentId,
      input: {
        target,
        prompt: "Which fruit?",
        history: [
          { role: "user", text: "Count the orchard" },
          { role: "tool", text: "synthetic tool output" },
          { role: "assistant", text: "seven pears" },
        ],
      },
    },
    expect.anything(),
  );
  expect(vault.read().threads).toHaveLength(1);
  expect(vault.read().threads[0]?.entries).toHaveLength(6);
});

it("requires a durable encrypted prompt before dispatch and retries reply writes without rerunning tools", async () => {
  const storage = memory();
  const write = vi.spyOn(storage, "replace");
  const run = privateRun();
  const vault = createThreadVault(storage, webVaultCrypto, "account-a", run);
  await vault.start();
  await vault.unlock(passphrase, passphrase);
  vault.compose(target);
  vault.setPrompt("Private prompt");
  write.mockRejectedValueOnce(new Error("quota"));
  await vault.send();
  expect(run).not.toHaveBeenCalled();
  expect(vault.read()).toMatchObject({ prompt: "Private prompt", error: "writeFailed" });
  run.mockImplementationOnce(async () => {
    write.mockRejectedValueOnce(new Error("quota"));
    return reply;
  });
  await vault.send();
  expect(vault.read()).toMatchObject({ error: "unsaved", unsaved: true });
  expect(vaultPage(vault.read(), true, "connected")).toMatchObject({
    showRetry: true,
    showPrompt: false,
    canLeave: false,
  });
  expect(vaultPage(vault.read()).rows).toHaveLength(3);
  await vault.saveReply();
  vault.lock();
  await vault.start();
  await vault.unlock(passphrase, "");
  vault.select(0);
  expect(vaultPage(vault.read()).rows).toHaveLength(3);
  expect(run).toHaveBeenCalledTimes(1);
});

it("cancels an in-flight request and rejects its late reply even after unlocking again", async () => {
  const started = Promise.withResolvers<AbortSignal>();
  const response = Promise.withResolvers<typeof reply>();
  const storage = memory();
  const vault = createThreadVault(storage, webVaultCrypto, null, (_, { signal }) => {
    started.resolve(signal);
    return response.promise;
  });
  await vault.start();
  await vault.unlock(passphrase, passphrase);
  vault.compose(target);
  vault.setPrompt("Count");
  const send = vault.send();
  const signal = await started.promise;
  expect(vaultPage(vault.read(), true, "connected")).toMatchObject({
    showPrompt: false,
    canLeave: false,
  });
  vault.lock();
  expect(signal.aborted).toBe(true);
  await vault.start();
  await vault.unlock(passphrase, "");
  response.resolve(reply);
  await send;
  vault.select(0);
  expect(vaultPage(vault.read(), true, "connected")).toMatchObject({
    showPrompt: true,
    notice: expect.anything(),
  });
  expect(vaultPage(vault.read(), false, "connected").showPrompt).toBe(false);
  expect(vaultPage(vault.read(), true, "reconnecting").showPrompt).toBe(false);
  expect(vault.read().threads).toMatchObject([{ pending: true, entries: [{ text: "Count" }] }]);
  expect(JSON.stringify(vault.read())).not.toContain("pears");
});
it("searches beyond the visible page offline on mobile and refuses writes from a stale window", async () => {
  const storage = memory();
  const run = vi.fn(async () =>
    AsyncResult.success([
      ...Array.from({ length: 201 }, (_, i) => ({
        kind: "dynamic_tool" as const,
        text: "tool number " + i,
      })),
      { kind: "assistant_message" as const, text: "complete" },
    ]),
  );
  const writer = createThreadVault(storage, webVaultCrypto, null, run);
  await writer.start();
  await writer.unlock(passphrase, passphrase);
  writer.compose(target);
  writer.setPrompt("Orchard");
  await writer.send();
  const reader = createThreadVault(storage, mobileVaultCrypto(webVaultCrypto.random), null, run);
  await reader.start();
  await reader.unlock(passphrase, "");
  reader.select(0);
  expect(vaultPage(reader.read()).rows.at(-1)).toMatchObject({ text: "complete" });
  expect(vaultPage(reader.read()).rows).toHaveLength(50);
  reader.showMore();
  expect(vaultPage(reader.read()).rows).toHaveLength(100);
  reader.search("TOOL NUMBER 0");
  expect(vaultPage(reader.read()).rows).toMatchObject([{ text: "tool number 0" }]);
  const before = await storage.read();
  await reader.remove();
  reader.cancelRemoval();
  expect(await storage.read()).toEqual(before);
  await reader.remove();
  await reader.remove();
  expect(reader.read().threads).toEqual([]);
  const after = await storage.read();
  expect(after).not.toEqual(before);
  writer.setPrompt("This prompt must not run");
  await writer.send();
  expect(writer.read().error).toBe("writeFailed");
  expect(await storage.read()).toEqual(after);
  expect(run).toHaveBeenCalledTimes(1);
});
it("preserves readable context when history has grown too long to send", async () => {
  const run = vi.fn(async () =>
    AsyncResult.success([{ kind: "assistant_message" as const, text: "x".repeat(512 * 1024) }]),
  );
  const storage = memory();
  const vault = createThreadVault(storage, webVaultCrypto, null, run);
  await vault.start();
  await vault.unlock(passphrase, passphrase);
  vault.compose(target);
  vault.setPrompt("First");
  await vault.send();
  const before = await storage.read();
  vault.setPrompt("Next");
  await vault.send();
  expect(vault.read().error).toBe("limit");
  expect(vaultPage(vault.read()).rows).toHaveLength(2);
  expect(await storage.read()).toEqual(before);
  expect(run).toHaveBeenCalledTimes(1);
});
