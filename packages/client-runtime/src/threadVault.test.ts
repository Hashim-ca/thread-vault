import { EnvironmentId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadTranscript } from "@t3tools/contracts/orchestrationV2";
import * as Base64 from "effect/encoding/Base64";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";

import { v2MessageRow, v2Now, v2ThreadId } from "./state/orchestrationV2TestFixtures.ts";
import { createThreadVault, vaultPage, webVaultCrypto, type VaultStorage } from "./threadVault.ts";
import { mobileVaultCrypto, mobileVaultStorage } from "./threadVaultMobile.ts";

const source = { environmentId: EnvironmentId.make("orchard"), threadId: v2ThreadId };
const passphrase = "eight red poires fraîches";
const first = v2MessageRow("inherited canary", 0);
if (first.item.type !== "user_message") throw new Error("Expected a message fixture.");
const transcript: OrchestrationV2ThreadTranscript = {
  threadId: v2ThreadId,
  updatedAt: v2Now,
  title: "Orchard inventory",
  items: [
    { ...first, visibility: "inherited", sourceThreadId: ThreadId.make("parent") },
    ...Array.from({ length: 200 }, (_, index) => ({
      ...v2MessageRow("apple " + index, index + 1),
      position: index + 1,
    })),
    {
      ...first,
      position: 201,
      item: {
        ...first.item,
        type: "command_execution",
        input: "count pears",
        output: "tool canary",
        exitCode: 0,
      },
    },
    {
      ...first,
      position: 202,
      item: {
        ...first.item,
        type: "assistant_message",
        messageId: MessageId.make("reply"),
        text: "response canary",
        streaming: false,
      },
    },
  ],
};

function memory(initial: string | null = null) {
  let stored = initial;
  return mobileVaultStorage(
    async () => stored,
    async (value) => {
      stored = value;
    },
  );
}

async function save(storage: VaultStorage, data = transcript) {
  const vault = createThreadVault(storage, webVaultCrypto, source, async () =>
    AsyncResult.success(data),
  );
  await vault.start();
  await vault.unlock(passphrase, passphrase);
  return vault;
}

it("saves the complete projected conversation, searches offline and locks without retaining a preview", async () => {
  const storage = memory();
  const vault = await save(storage);
  expect(vault.read()).toMatchObject({ phase: "open", saved: true });
  expect(vaultPage(vault.read()).more).toBe(true);
  expect(vaultPage(vault.read()).rows[0]).toMatchObject({ text: "inherited canary" });
  vault.showMore();
  expect(vaultPage(vault.read()).rows).toHaveLength(100);
  vault.search("TOOL CANARY");
  expect(vaultPage(vault.read()).rows).toEqual([
    { kind: "command_execution", position: 201, text: "count pears\ntool canary\nexit 0" },
  ]);
  vault.lock();
  expect(vault.read()).toMatchObject({ copies: [], selected: null, query: "", saved: false });
  const encrypted = await storage.read();
  expect(encrypted).toMatch(/^T3VAULT1\./);
  for (const secret of [
    passphrase,
    transcript.title,
    "inherited canary",
    "tool canary",
    "response canary",
    "count pears",
  ]) {
    expect(encrypted).not.toContain(secret);
  }
  const offline = vi.fn(async () => AsyncResult.success(transcript));
  const reader = createThreadVault(
    storage,
    mobileVaultCrypto(webVaultCrypto.random),
    null,
    offline,
  );
  await reader.start();
  expect(reader.read()).toMatchObject({ phase: "locked", copies: [] });
  await reader.unlock(passphrase, "");
  expect(reader.read().copies[0]?.entries).toHaveLength(203);
  for (const query of ["orchard", "Response CANARY", "tool canary", "apple 199"]) {
    reader.search(query);
    expect(vaultPage(reader.read()).rows).toHaveLength(1);
  }
  reader.select(0);
  await reader.remove();
  expect(await storage.read()).toBe(encrypted);
  reader.cancelRemoval();
  await reader.remove();
  await reader.remove();
  expect(reader.read().copies).toEqual([]);
  expect(offline).not.toHaveBeenCalled();
  const reopened = await save(storage);
  expect(reopened.read().copies).toHaveLength(1);
});

it("authenticates before requesting a transcript and never overwrites a rejected vault", async () => {
  const storage = memory();
  await save(storage);
  const value = await storage.read();
  if (value === null) throw new Error("No vault saved.");
  const [version, salt, iv, body] = value.split(".");
  const flip = (text: string) => (text.startsWith("A") ? "B" : "A") + text.slice(1);
  const load = vi.fn(async () => AsyncResult.success(transcript));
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
    const vault = createThreadVault(copy, webVaultCrypto, source, load);
    await vault.start();
    await vault.unlock(password, "");
    expect(vault.read()).toMatchObject({ phase: "locked", error: "failed", copies: [] });
    expect(await copy.read()).toBe(stored);
  }
  expect(load).not.toHaveBeenCalled();
});

it("rejects malformed authenticated content", async () => {
  const salt = webVaultCrypto.random(16);
  const iv = webVaultCrypto.random(12);
  const key = await webVaultCrypto.derive(passphrase, salt);
  const body = await key.encrypt(
    iv,
    new TextEncoder().encode('[{"title":"canary","entries":null}]'),
  );
  const storage = memory(
    ["T3VAULT1", Base64.encode(salt), Base64.encode(iv), Base64.encode(body)].join("."),
  );
  const vault = await save(storage);
  expect(vault.read()).toMatchObject({ phase: "locked", error: "failed", copies: [] });
});

it("does not initialize from an empty, different or incomplete transcript", async () => {
  const storage = memory();
  for (const data of [
    { ...transcript, items: [] },
    { ...transcript, threadId: ThreadId.make("wrong") },
    { ...transcript, items: [{ ...first, item: { ...first.item, textOmitted: true as const } }] },
  ]) {
    const vault = await save(storage, data);
    expect(vault.read()).toMatchObject({ phase: "create", error: "fetchFailed" });
    expect(await storage.read()).toBeNull();
  }
});

it("cancels a pending save when locked, even if the transport replies later", async () => {
  const storage = memory();
  const started = Promise.withResolvers<AbortSignal>();
  const loaded = Promise.withResolvers<void>();
  const vault = createThreadVault(storage, webVaultCrypto, source, async (input, { signal }) => {
    expect(input).toEqual({ environmentId: source.environmentId, input: { threadId: v2ThreadId } });
    started.resolve(signal);
    await loaded.promise;
    return AsyncResult.success(transcript);
  });
  await vault.start();
  await vault.unlock("short", "short");
  expect(vault.read().error).toBe("invalid");
  await vault.unlock(passphrase, "mismatch");
  expect(vault.read().error).toBe("invalid");
  const pending = vault.unlock(passphrase, passphrase);
  const signal = await started.promise;
  vault.lock();
  expect(signal.aborted).toBe(true);
  loaded.resolve();
  await pending;
  expect(vault.read().copies).toEqual([]);
  expect(await storage.read()).toBeNull();
});

it("keeps previous copies on an oversized save, failed write or stale deletion", async () => {
  const storage = memory();
  const stale = await save(storage);
  const before = await storage.read();
  const full = await save(storage, {
    ...transcript,
    items: [v2MessageRow("x".repeat(32 * 1024 * 1024), 0)],
  });
  expect(full.read().error).toBe("full");
  expect(await storage.read()).toBe(before);
  const failed = await save({
    read: storage.read,
    replace: async () => {
      throw new Error("quota");
    },
  });
  expect(failed.read().error).toBe("writeFailed");
  const latest = await save(storage, { ...transcript, title: "Second" });
  expect(latest.read().copies.map((copy) => copy.title)).toEqual(["Second", transcript.title]);
  const after = await storage.read();
  await stale.remove();
  await stale.remove();
  expect(stale.read().error).toBe("writeFailed");
  expect(await storage.read()).toBe(after);
});

const target = {
  environmentId: source.environmentId,
  projectId: ProjectId.make("orchard-project"),
  workspaceRoot: "/synthetic/trees",
  provider: "codex",
} as const;
const reply = AsyncResult.success([
  { kind: "command_execution", text: "synthetic tool output" },
  { kind: "assistant_message", text: "seven pears" },
] as const);
const privateRun = () => vi.fn(async () => reply);

function privateVault(
  storage: VaultStorage,
  run = privateRun(),
  accountId: string | null = "account-a",
) {
  return createThreadVault(
    storage,
    webVaultCrypto,
    null,
    async () => AsyncResult.success(transcript),
    { accountId, run },
  );
}

it("binds live turns to the original account and restores context only on a new send", async () => {
  const storage = memory();
  const run = privateRun();
  const vault = privateVault(storage, run);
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
    const other = privateVault(storage, run, accountId);
    await other.start();
    await other.unlock(passphrase, "");
    expect(other.read()).toMatchObject({ phase: "locked", error: "failed", copies: [] });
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
  expect(vault.read().copies).toHaveLength(1);
  expect(vault.read().copies[0]?.entries).toHaveLength(6);
});

it("requires a durable encrypted prompt before dispatch and retries reply writes without rerunning tools", async () => {
  const storage = memory();
  const write = vi.spyOn(storage, "replace");
  const run = privateRun();
  const vault = privateVault(storage, run);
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
  expect(vault.read()).toMatchObject({ error: "privateUnsaved", unsaved: true });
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
  const vault = createThreadVault(
    storage,
    webVaultCrypto,
    null,
    async () => AsyncResult.success(transcript),
    {
      accountId: null,
      run: (_, { signal }) => {
        started.resolve(signal);
        return response.promise;
      },
    },
  );
  await vault.start();
  await vault.unlock(passphrase, passphrase);
  vault.compose(target);
  vault.setPrompt("Count");
  const send = vault.send();
  const signal = await started.promise;
  vault.lock();
  expect(signal.aborted).toBe(true);
  await vault.start();
  await vault.unlock(passphrase, "");
  response.resolve(reply);
  await send;
  expect(vault.read().copies).toMatchObject([{ pending: true, entries: [{ text: "Count" }] }]);
  expect(JSON.stringify(vault.read())).not.toContain("pears");
});
