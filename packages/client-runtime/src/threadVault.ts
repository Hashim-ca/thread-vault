import { bytesToHex } from "@noble/hashes/utils.js";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  PrivateThreadTarget,
  type PrivateTurnInput,
  type PrivateTurnResult,
} from "@t3tools/contracts/environmentHttp";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ThreadTranscript } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Base64 from "effect/encoding/Base64";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { type M, msg } from "gt-i18n";

import type { AtomCommandResult } from "./state/runtime.ts";
import { turnItemNeedsDetailFetch } from "./work-log/itemDetail.ts";

const Copy = Schema.Struct({
  title: Schema.String,
  savedAt: Schema.String,
  target: Schema.optionalKey(PrivateThreadTarget),
  pending: Schema.optionalKey(Schema.Boolean),
  entries: Schema.Array(
    Schema.Struct({ position: Schema.Number, kind: Schema.String, text: Schema.String }),
  ),
});
type Copy = typeof Copy.Type;
const decodeCopies = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Copy)));
const encoder = new TextEncoder();
const version = "T3VAULT1";
const header = encoder.encode(version);
const byteLimit = 32 * 1024 * 1024;

export const vaultMessages = {
  private: msg("Private threads"),
  privateHelp: msg(
    "T3 encrypts history on this device. Each message sends the conversation to the Linux host and provider. Locking leaves project edits, command effects and provider records in place.",
  ),
  account: msg("Use this T3 account and your device passphrase to reopen."),
  privateCreate: msg("Create private vault"),
  privateGuidance: msg(
    "Use at least 12 characters. One passphrase opens your private threads on this device.",
  ),
  privateSearch: msg("Search private threads"),
  privateNew: msg("New private thread"),
  privateBack: msg("All private threads"),
  privateRemove: msg("Delete private thread"),
  privateWarning: msg("Permanently delete this private thread from this device?"),
  privatePrompt: msg("Message privately"),
  privateSend: msg("Send"),
  privateRunning: msg("Working… Locking stops waiting for the reply. Edits may still finish."),
  privateMissing: msg("The last reply was not saved. Check the project before sending again."),
  privateFailed: msg(
    "No reply received. Check the Linux host, provider sign-in and connection. Edits may have run.",
  ),
  privateRetry: msg("Save reply again"),
  privateUnsaved: msg(
    "Reply not saved. Locking will discard it. Check storage and other open windows.",
  ),
  privateUnavailable: msg(
    "Connect to this project with permission to run commands and edit files.",
  ),
  privateLimit: msg("This thread is too long to send. Start another private thread."),
  title: msg("Encrypted copies"),
  save: msg("Save encrypted copy"),
  notice: msg(
    "Only this copy is encrypted. The original thread, search results and provider logs are unchanged.",
  ),
  guidance: msg(
    "Use at least 12 characters. This passphrase opens all saved copies on this device.",
  ),
  limit: msg(
    "Saves transcript text and tool activity only. Attachments and external files are excluded.",
  ),
  more: msg("Show more"),
  none: msg("No matches"),
  back: msg("All copies"),
  open: msg("Open vault"),
  cancel: msg("Cancel"),
  working: msg("Opening vault…"),
  local: msg(
    "This vault stays on this device. Clearing app or site data removes it. There is no passphrase recovery.",
  ),
  empty: msg("Choose “Save encrypted copy” from a thread menu to start a vault on this device."),
  password: msg("Passphrase"),
  confirm: msg("Repeat passphrase"),
  create: msg("Create vault and save"),
  unlock: msg("Unlock"),
  unlockSave: msg("Unlock and save"),
  lock: msg("Lock"),
  search: msg("Search encrypted copies"),
  remove: msg("Remove copy"),
  warning: msg("Permanently remove this saved copy from this device?"),
  invalid: msg("Use at least 12 characters and enter the same passphrase twice."),
  failed: msg("Cannot unlock the vault. Check the passphrase and try again."),
  unavailable: msg("Cannot access local vault storage."),
  fetchFailed: msg("Could not load the full thread. Check the connection and thread size."),
  writeFailed: msg("Could not save changes. Reopen the vault and check available storage."),
  full: msg("The vault would exceed 32 MiB. No copy was saved."),
  saved: msg("Copy saved on this device."),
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
  scope?: string,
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
    scope ? new Uint8Array([...saltBytes, ...encoder.encode(scope)]) : saltBytes,
  );
  const copies =
    nonce && body
      ? decodeCopies(new TextDecoder().decode(await key.decrypt(decode(nonce), decode(body))))
      : [];
  return {
    copies,
    async seal(next: ReadonlyArray<Copy>) {
      const bytes = encoder.encode(JSON.stringify(next));
      if (bytes.length > byteLimit) return null;
      const iv = crypto.random(12);
      return [version, salt, Base64.encode(iv), Base64.encode(await key.encrypt(iv, bytes))].join(
        ".",
      );
    },
  };
}

function copyTranscript(transcript: OrchestrationV2ThreadTranscript): Copy {
  if (!transcript.items.length) throw new Error("Empty transcript.");
  return {
    title: transcript.title,
    savedAt: DateTime.formatIso(DateTime.nowUnsafe()),
    entries: transcript.items.map(({ item, position }) => {
      if (
        item.deferredWork ||
        turnItemNeedsDetailFetch(item) ||
        ("textOmitted" in item && item.textOmitted)
      ) {
        throw new Error("Incomplete transcript.");
      }
      const entry = { kind: item.type, position };
      if (item.type === "user_message" || item.type === "assistant_message")
        return {
          ...entry,
          text: [item.text, ...(item.attachments ?? []).map((file) => file.name)].join("\n"),
        };
      if (item.type === "todo_list")
        return {
          ...entry,
          text: [item.explanation, ...item.steps.map((step) => step.status + " · " + step.text)]
            .filter(Boolean)
            .join("\n"),
        };
      if (item.type === "proposed_plan") return { ...entry, text: item.markdown };
      if (item.type === "notification")
        return { ...entry, text: [item.summary, item.detail].filter(Boolean).join("\n") };
      if (item.type === "command_execution")
        return {
          ...entry,
          text: [
            item.input,
            item.output,
            item.exitCode === undefined ? "" : "exit " + item.exitCode,
          ]
            .filter(Boolean)
            .join("\n"),
        };
      if (item.type === "reasoning") return { ...entry, text: item.text };
      if (item.type === "dynamic_tool") {
        const { toolName, input, output, outputExpired } = item;
        return {
          ...entry,
          text: JSON.stringify({ toolName, input, output, outputExpired }, null, 2),
        };
      }
      if (item.type === "system_notice") return { ...entry, text: item.message };
      const details = Object.fromEntries(
        Object.entries(item).filter(
          ([name]) =>
            !["id", "nativeItemRef", "ordinal", "updatedAt", "startedAt", "completedAt"].includes(
              name,
            ) && !name.endsWith("Id"),
        ),
      );
      return { ...entry, text: JSON.stringify(details, null, 2) };
    }),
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

interface VaultView extends Readonly<typeof readerDefaults> {
  phase: "loading" | "empty" | "create" | "locked" | "busy" | "open" | "unavailable";
  error?: keyof typeof vaultMessages | undefined;
  target?: PrivateThreadTarget | undefined;
  copies: ReadonlyArray<Copy>;
  selected: number | null;
  saving: boolean;
  saved: boolean;
}

export function createThreadVault(
  storage: VaultStorage,
  crypto: VaultCrypto,
  source: ScopedThreadRef | null,
  load: (
    input: {
      environmentId: ScopedThreadRef["environmentId"];
      input: { threadId: ScopedThreadRef["threadId"] };
    },
    options: { signal: AbortSignal },
  ) => Promise<AtomCommandResult<OrchestrationV2ThreadTranscript, unknown>>,
  privateMode?: {
    accountId: string | null;
    run: (
      input: { environmentId: PrivateThreadTarget["environmentId"]; input: PrivateTurnInput },
      options: { signal: AbortSignal },
    ) => Promise<AtomCommandResult<PrivateTurnResult, unknown>>;
  },
) {
  const listeners = new Set<() => void>();
  let view: VaultView = {
    ...readerDefaults,
    phase: "loading",
    copies: [],
    selected: null,
    saving: source !== null,
    saved: false,
  };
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
    publish({
      ...readerDefaults,
      phase: "loading",
      copies: [],
      selected: null,
      saving: view.saving,
      saved: false,
    });
  }
  async function start() {
    const { signal } = controller;
    try {
      const result = await storage.read();
      if (signal.aborted) return;
      stored = result;
      publish({
        ...view,
        phase: stored !== null ? "locked" : view.saving || privateMode ? "create" : "empty",
      });
    } catch {
      if (!signal.aborted) publish({ ...view, phase: "unavailable", error: "unavailable" });
    }
  }
  async function commit(copies: ReadonlyArray<Copy>, signal: AbortSignal) {
    if (!seal) throw new Error("Vault locked.");
    const encrypted = await seal(copies);
    if (signal.aborted) return;
    if (encrypted === null) throw new RangeError("Vault too large.");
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
    publish({
      ...readerDefaults,
      phase: "busy",
      copies: [],
      selected: null,
      saving: view.saving,
      saved: false,
    });
    let error: keyof typeof vaultMessages = "failed";
    try {
      const vault = await openVault(
        stored,
        passphrase,
        crypto,
        privateMode && privateVaultName(privateMode.accountId),
      );
      if (signal.aborted) return;
      seal = vault.seal;
      let copies = vault.copies;
      const saving = view.saving && source !== null;
      if (privateMode && stored === null) {
        error = "writeFailed";
        await commit([], signal);
        if (signal.aborted) return;
      }
      if (saving) {
        error = "fetchFailed";
        const result = await load(
          { environmentId: source.environmentId, input: { threadId: source.threadId } },
          { signal },
        );
        if (signal.aborted) return;
        if (result._tag !== "Success" || result.value.threadId !== source.threadId)
          throw new Error("Transcript unavailable.");
        copies = [copyTranscript(result.value), ...copies];
        error = "writeFailed";
        await commit(copies, signal);
        if (signal.aborted) return;
      }
      publish({
        ...readerDefaults,
        phase: "open",
        copies,
        selected: saving ? 0 : null,
        saving: false,
        saved: saving,
      });
    } catch (cause) {
      if (signal.aborted) return;
      seal = undefined;
      publish({
        ...view,
        phase,
        error: error === "writeFailed" && cause instanceof RangeError ? "full" : error,
      });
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
      const copies = previous.copies.filter((_, index) => index !== previous.selected);
      await commit(copies, signal);
      if (!signal.aborted)
        publish({
          ...readerDefaults,
          phase: "open",
          copies,
          selected: null,
          saving: false,
          saved: false,
        });
    } catch {
      if (!signal.aborted) publish({ ...previous, error: "writeFailed" });
    }
  }
  async function saveReply() {
    if (!view.unsaved || view.running) return;
    const { signal } = controller;
    publish({ ...view, running: true, error: undefined });
    try {
      await commit(view.copies, signal);
      if (!signal.aborted) publish({ ...view, running: false, unsaved: false });
    } catch {
      if (!signal.aborted) publish({ ...view, running: false, error: "privateUnsaved" });
    }
  }
  async function send() {
    const { target, prompt, selected, copies } = view;
    if (
      !privateMode ||
      !target ||
      view.phase !== "open" ||
      view.running ||
      view.unsaved ||
      !prompt.trim()
    )
      return;
    const current = selected === null ? undefined : copies[selected];
    const entries = current?.entries ?? [];
    if (
      entries.length > 2_000 ||
      prompt.length > 64 * 1024 ||
      entries.reduce((sum, entry) => sum + entry.text.length, prompt.length) > 512 * 1024
    ) {
      publish({ ...view, error: "privateLimit" });
      return;
    }
    const { signal } = controller;
    const next: Copy = {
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
    const rest = copies.filter((_, i) => i !== selected);
    publish({ ...view, running: true, error: undefined, confirming: false });
    try {
      await commit([next, ...rest], signal);
    } catch {
      if (!signal.aborted) publish({ ...view, running: false, error: "writeFailed" });
      return;
    }
    if (signal.aborted) return;
    publish({ ...view, ...readerDefaults, copies: [next, ...rest], selected: 0, running: true });
    try {
      const result = await privateMode.run(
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
      if (result._tag !== "Success") {
        publish({ ...view, running: false, error: "privateFailed" });
        return;
      }
      const completed = {
        ...next,
        pending: false,
        entries: [
          ...next.entries,
          ...result.value.map((item, i) => ({ ...item, position: next.entries.length + i })),
        ],
      };
      publish({ ...view, copies: [completed, ...rest], unsaved: true, running: false });
      await saveReply();
    } catch {
      if (!signal.aborted) publish({ ...view, running: false, error: "privateFailed" });
    }
  }
  return {
    privateMode: privateMode !== undefined,
    compose(target: PrivateThreadTarget) {
      if (privateMode && view.phase === "open" && !view.running && !view.unsaved)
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
          target: selected === null ? undefined : view.copies[selected]?.target,
          error: undefined,
          saved: false,
        });
    },
  };
}

export type ThreadVault = ReturnType<typeof createThreadVault>;

const entryLabels = new Map([
  ["user_message", msg("User message")],
  ["assistant_message", msg("Assistant message")],
  ["reasoning", msg("Reasoning")],
  ["command_execution", msg("Command")],
  ["dynamic_tool", msg("Tool call")],
  ["todo_list", msg("Plan updated")],
  ["proposed_plan", msg("Proposed plan")],
  ["notification", msg("Activity")],
  ["system_notice", msg("System")],
  ["file_search", msg("Search")],
  ["web_search", msg("Search")],
  ["file_change", msg("File change")],
  ["subagent", msg("Subagent")],
  ["error", msg("Error")],
]);

export function vaultEntryLabel(kind: string, resolve: M) {
  return resolve(entryLabels.get(kind) ?? msg("Activity"));
}

export function vaultPage(view: VaultView) {
  const { limit } = view;
  const query = view.query.trim().toLowerCase();
  const selected = view.selected === null ? undefined : view.copies[view.selected];
  const matches = (entry: Copy["entries"][number]) =>
    entry.text.toLowerCase().includes(query) ||
    entry.kind.replaceAll("_", " ").toLowerCase().includes(query);
  const rows = selected
    ? query
      ? selected.entries.filter(matches)
      : selected.entries
    : view.target
      ? []
      : view.copies.flatMap((copy, index) =>
          !query || copy.title.toLowerCase().includes(query) || copy.entries.some(matches)
            ? [{ index, ...copy }]
            : [],
        );
  return {
    selected,
    rows: selected?.target ? rows.slice(-limit) : rows.slice(0, limit),
    more: rows.length > limit,
  };
}
