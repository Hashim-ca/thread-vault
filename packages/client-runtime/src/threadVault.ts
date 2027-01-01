import { bytesToHex } from "@noble/hashes/utils.js";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  PrivateThreadTarget,
  type PrivateTurnInput,
  PrivateTurnResult,
} from "@t3tools/contracts/environmentHttp";
import * as DateTime from "effect/DateTime";
import * as Base64 from "effect/encoding/Base64";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";

import type { EnvironmentConnectionPhase } from "./connection/presentation.ts";
import type { AtomCommandResult } from "./state/runtime.ts";

const PrivateThread = Schema.Struct({
  title: Schema.String,
  savedAt: Schema.String,
  target: PrivateThreadTarget,
  pending: Schema.Boolean,
  entries: Schema.Array(
    Schema.Struct({
      position: Schema.Number,
      kind: Schema.Literals(["user_message", ...PrivateTurnResult.value.fields.kind.literals]),
      text: Schema.String,
    }),
  ),
});
type PrivateThread = typeof PrivateThread.Type;
const decodeThreads = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(PrivateThread)));
const encoder = new TextEncoder();
const version = "T3VAULT1";
const header = encoder.encode(version);
const byteLimit = 32 * 1024 * 1024;

export const vaultMessages = {
  title: msg("Private threads"),
  help: msg(
    "T3 encrypts history on this device. Each message sends the conversation to the Linux host and provider. Locking leaves project edits, command effects and provider records in place.",
  ),
  account: msg("Use this T3 account and your device passphrase to reopen."),
  create: msg("Create private vault"),
  guidance: msg(
    "Use at least 12 characters. One passphrase opens your private threads on this device.",
  ),
  search: msg("Search private threads"),
  new: msg("New private thread"),
  back: msg("All private threads"),
  remove: msg("Delete private thread"),
  warning: msg("Permanently delete this private thread from this device?"),
  prompt: msg("Message privately"),
  send: msg("Send"),
  running: msg("Working… Locking stops waiting for the reply. Edits may still finish."),
  missing: msg("The last reply was not saved. Check the project before sending again."),
  sendFailed: msg(
    "No reply received. Check the Linux host, provider sign-in and connection. Edits may have run.",
  ),
  retry: msg("Save reply again"),
  unsaved: msg("Reply not saved. Locking will discard it. Check storage and other open windows."),
  offline: msg("Connect to this project with permission to run commands and edit files."),
  limit: msg("This thread is too long to send. Start another private thread."),
  more: msg("Show more"),
  none: msg("No matches"),
  cancel: msg("Cancel"),
  working: msg("Opening vault…"),
  local: msg(
    "This vault stays on this device. Clearing app or site data removes it. There is no passphrase recovery.",
  ),
  password: msg("Passphrase"),
  confirm: msg("Repeat passphrase"),
  unlock: msg("Unlock"),
  lock: msg("Lock"),
  invalid: msg("Use at least 12 characters and enter the same passphrase twice."),
  failed: msg("Cannot unlock the vault. Check the passphrase and try again."),
  unavailable: msg("Cannot access local vault storage."),
  writeFailed: msg("Could not save changes. Reopen the vault and check available storage."),
};

export interface VaultStorage {
  read(): Promise<string | null>;
  /** Reject a stale writer instead of losing changes from another window. */
  replace(expected: string | null, value: string): Promise<void>;
}

export interface VaultCrypto {
  random(length: number): Uint8Array<ArrayBuffer>;
  derive(
    passphrase: string,
    salt: Uint8Array<ArrayBuffer>,
  ): Promise<{
    encrypt(iv: Uint8Array<ArrayBuffer>, bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array>;
    decrypt(iv: Uint8Array<ArrayBuffer>, bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array>;
  }>;
}

export const webVaultCrypto: VaultCrypto = {
  random: (length) => crypto.getRandomValues(new Uint8Array(length)),
  async derive(passphrase, salt) {
    const material = await crypto.subtle.importKey(
      "raw",
      encoder.encode(passphrase),
      "PBKDF2",
      false,
      ["deriveKey"],
    );
    const key = await crypto.subtle.deriveKey(
      { name: "PBKDF2", salt, iterations: 600_000, hash: "SHA-256" },
      material,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
    return {
      encrypt: async (iv, bytes) =>
        new Uint8Array(
          await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: header }, key, bytes),
        ),
      decrypt: async (iv, bytes) =>
        new Uint8Array(
          await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: header }, key, bytes),
        ),
    };
  },
};

function decode(value: string) {
  const result = Base64.decode(value);
  if (Result.isFailure(result)) throw new Error("Invalid vault.");
  return new Uint8Array(result.success);
}

export function privateVaultName(accountId: string | null) {
  return accountId === null
    ? "private-local"
    : "private-" + bytesToHex(sha256(encoder.encode(accountId)));
}

async function openVault(
  stored: string | null,
  passphrase: string,
  crypto: VaultCrypto,
  scope: string,
) {
  if (stored && stored.length > Math.ceil((byteLimit * 4) / 3) + 100)
    throw new Error("Invalid length.");
  const [format, salt, nonce, body, extra] = stored?.split(".", 5) ?? [
    version,
    Base64.encode(crypto.random(16)),
  ];
  if (
    format !== version ||
    !salt ||
    extra !== undefined ||
    (stored !== null && (nonce?.length !== 16 || !body))
  ) {
    throw new Error("Invalid vault.");
  }
  const saltBytes = decode(salt);
  if (saltBytes.length !== 16) throw new Error("Invalid salt.");
  const key = await crypto.derive(
    passphrase,
    new Uint8Array([...saltBytes, ...encoder.encode(scope)]),
  );
  const threads =
    nonce && body
      ? decodeThreads(new TextDecoder().decode(await key.decrypt(decode(nonce), decode(body))))
      : [];
  return {
    threads,
    async seal(next: ReadonlyArray<PrivateThread>) {
      const bytes = encoder.encode(JSON.stringify(next));
      if (bytes.length > byteLimit) throw new RangeError("Vault too large.");
      const iv = crypto.random(12);
      return [version, salt, Base64.encode(iv), Base64.encode(await key.encrypt(iv, bytes))].join(
        ".",
      );
    },
  };
}

const readerDefaults = {
  query: "",
  limit: 50,
  confirming: false,
  prompt: "",
  running: false,
  unsaved: false,
};

export interface VaultView extends Readonly<typeof readerDefaults> {
  phase: "loading" | "create" | "locked" | "busy" | "open" | "unavailable";
  error?: keyof typeof vaultMessages | undefined;
  target?: PrivateThreadTarget | undefined;
  threads: ReadonlyArray<PrivateThread>;
  selected: number | null;
}
const initial: VaultView = { ...readerDefaults, phase: "loading", threads: [], selected: null };

export function createThreadVault(
  storage: VaultStorage,
  crypto: VaultCrypto,
  accountId: string | null,
  run: (
    input: { environmentId: PrivateThreadTarget["environmentId"]; input: PrivateTurnInput },
    options: { signal: AbortSignal },
  ) => Promise<AtomCommandResult<PrivateTurnResult, unknown>>,
) {
  const listeners = new Set<() => void>();
  let view = initial;
  let stored: string | null = null;
  let seal: Awaited<ReturnType<typeof openVault>>["seal"] | undefined;
  let controller = new AbortController();
  function publish(next: VaultView) {
    view = next;
    for (const listener of listeners) listener();
  }
  function lock() {
    controller.abort();
    controller = new AbortController();
    seal = undefined;
    stored = null;
    publish(initial);
  }
  async function start() {
    const { signal } = controller;
    try {
      const result = await storage.read();
      if (signal.aborted) return;
      stored = result;
      publish({ ...view, phase: stored === null ? "create" : "locked" });
    } catch {
      if (!signal.aborted) publish({ ...view, phase: "unavailable", error: "unavailable" });
    }
  }
  async function commit(threads: ReadonlyArray<PrivateThread>, signal: AbortSignal) {
    if (!seal) throw new Error("Vault locked.");
    const encrypted = await seal(threads);
    if (signal.aborted) return;
    await storage.replace(stored, encrypted);
    if (!signal.aborted) stored = encrypted;
  }
  async function unlock(passphrase: string, confirmation: string) {
    const phase = view.phase;
    if (phase !== "create" && phase !== "locked") return;
    if (phase === "create" && (passphrase.length < 12 || confirmation !== passphrase)) {
      publish({ ...view, error: "invalid" });
      return;
    }
    const { signal } = controller;
    publish({ ...initial, phase: "busy" });
    try {
      const vault = await openVault(stored, passphrase, crypto, privateVaultName(accountId));
      if (signal.aborted) return;
      seal = vault.seal;
      if (stored === null) await commit([], signal);
      if (!signal.aborted) publish({ ...initial, phase: "open", threads: vault.threads });
    } catch {
      if (signal.aborted) return;
      seal = undefined;
      publish({ ...initial, phase, error: phase === "create" ? "writeFailed" : "failed" });
    }
  }
  async function remove() {
    if (view.phase !== "open" || view.selected === null || view.running || view.unsaved) return;
    const { signal } = controller;
    if (!view.confirming) {
      publish({ ...view, confirming: true });
      return;
    }
    const previous = view;
    publish({ ...view, phase: "busy" });
    try {
      const threads = previous.threads.filter((_, index) => index !== previous.selected);
      await commit(threads, signal);
      if (!signal.aborted) publish({ ...initial, phase: "open", threads });
    } catch {
      if (!signal.aborted) publish({ ...previous, error: "writeFailed" });
    }
  }
  async function saveReply() {
    if (!view.unsaved || view.running) return;
    const { signal } = controller;
    publish({ ...view, running: true, error: undefined });
    try {
      await commit(view.threads, signal);
      if (!signal.aborted) publish({ ...view, running: false, unsaved: false });
    } catch {
      if (!signal.aborted) publish({ ...view, running: false, error: "unsaved" });
    }
  }
  async function send() {
    const { target, prompt, selected, threads } = view;
    if (!target || view.phase !== "open" || view.running || view.unsaved || !prompt.trim()) return;
    const current = selected === null ? undefined : threads[selected];
    const entries = current?.entries ?? [];
    if (
      entries.length > 2_000 ||
      prompt.length > 64 * 1024 ||
      entries.reduce((sum, entry) => sum + entry.text.length, prompt.length) > 512 * 1024
    ) {
      publish({ ...view, error: "limit" });
      return;
    }
    const { signal } = controller;
    const next: PrivateThread = {
      title:
        current?.title ??
        prompt
          .trim()
          .slice(0, 80)
          .replace(/\n[\s\S]*/u, ""),
      target,
      savedAt: DateTime.formatIso(DateTime.nowUnsafe()),
      entries: [...entries, { position: entries.length, kind: "user_message", text: prompt }],
      pending: true,
    };
    const rest = threads.filter((_, i) => i !== selected);
    publish({ ...view, running: true, error: undefined, confirming: false });
    try {
      await commit([next, ...rest], signal);
    } catch {
      if (!signal.aborted) publish({ ...view, running: false, error: "writeFailed" });
      return;
    }
    if (signal.aborted) return;
    publish({ ...view, ...readerDefaults, threads: [next, ...rest], selected: 0, running: true });
    try {
      const result = await run(
        {
          environmentId: target.environmentId,
          input: {
            target,
            prompt,
            history: entries.map(({ kind, text }) => ({
              role:
                kind === "user_message"
                  ? "user"
                  : kind === "assistant_message"
                    ? "assistant"
                    : "tool",
              text,
            })),
          },
        },
        { signal },
      );
      if (signal.aborted) return;
      if (result._tag !== "Success")
        return publish({ ...view, running: false, error: "sendFailed" });
      const completed = {
        ...next,
        pending: false,
        entries: [
          ...next.entries,
          ...result.value.map((item, i) => ({ ...item, position: next.entries.length + i })),
        ],
      };
      publish({ ...view, threads: [completed, ...rest], unsaved: true, running: false });
      await saveReply();
    } catch {
      if (!signal.aborted) publish({ ...view, running: false, error: "sendFailed" });
    }
  }
  return {
    compose(target: PrivateThreadTarget) {
      if (view.phase === "open" && !view.running && !view.unsaved)
        publish({ ...view, ...readerDefaults, target, selected: null, error: undefined });
    },
    setPrompt(prompt: string) {
      if (view.phase === "open" && view.target && !view.running) publish({ ...view, prompt });
    },
    send,
    saveReply,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    read: () => view,
    start,
    lock,
    unlock,
    remove,
    cancelRemoval() {
      publish({ ...view, confirming: false });
    },
    search(query: string) {
      if (view.phase === "open") publish({ ...view, query, limit: 50, confirming: false });
    },
    showMore() {
      publish({ ...view, limit: view.limit + 50 });
    },
    select(selected: number | null) {
      if (view.phase === "open" && !view.running && !view.unsaved)
        publish({
          ...view,
          ...readerDefaults,
          selected,
          target: selected === null ? undefined : view.threads[selected]?.target,
          error: undefined,
        });
    },
  };
}

export type ThreadVault = ReturnType<typeof createThreadVault>;

export const vaultEntryLabels = {
  user_message: msg("User message"),
  assistant_message: msg("Assistant message"),
  command_execution: msg("Command"),
  dynamic_tool: msg("Tool call"),
  file_change: msg("File change"),
};

export const privateProviderNames = { codex: "Codex", claudeAgent: "Claude Code" };
export const privateProviders = PrivateThreadTarget.fields.provider.literals;

export function vaultPage(view: VaultView, permitted = false, phase?: EnvironmentConnectionPhase) {
  const canSend = permitted && phase === "connected";
  const { limit } = view;
  const query = view.query.trim().toLowerCase();
  const selected = view.selected === null ? undefined : view.threads[view.selected];
  const matches = (entry: PrivateThread["entries"][number]) =>
    entry.text.toLowerCase().includes(query) || entry.kind.replaceAll("_", " ").includes(query);
  const rows = selected
    ? query
      ? selected.entries.filter(matches)
      : selected.entries
    : view.target
      ? []
      : view.threads.flatMap((thread, index) =>
          !query || thread.title.toLowerCase().includes(query) || thread.entries.some(matches)
            ? [{ index, ...thread }]
            : [],
        );
  const canLeave = !!view.target && !view.running && !view.unsaved;
  const composing = view.target && !view.confirming;
  let notice;
  if (composing && view.running) notice = vaultMessages.running;
  else if (composing && !view.unsaved && !canSend) notice = vaultMessages.offline;
  else if (composing && selected?.pending && !view.error) notice = vaultMessages.missing;
  return {
    selected,
    notice,
    showPrompt: canLeave && !view.confirming && canSend,
    showRetry: view.unsaved && !view.running,
    rows: selected ? rows.slice(-limit) : rows.slice(0, limit),
    showProjects: !view.target && !query,
    canSearch: !view.target || !!selected,
    noMatches: !rows.length && !!query,
    canLeave,
    more: rows.length > limit,
  };
}
