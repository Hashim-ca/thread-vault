import { RegistryContext } from "@effect/atom-react";
import { managedRelaySessionAtom } from "@t3tools/client-runtime/relay";
import {
  createThreadVault,
  privateVaultName,
  webVaultCrypto,
} from "@t3tools/client-runtime/thread-vault";
import { EnvironmentId, ProjectId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { threadVaultStorage, vaultStorage } from "../lib/threadVaultStorage";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { ThreadVaultDialogHost } from "./LazyRootDialogs";
import { closeThreadVault, openThreadVault } from "./threadVaultDialogStore";
import "~/index.css";

it("reads a saved copy from IndexedDB without an environment and hides it on page exit", async () => {
  const threadId = ThreadId.make("orchard");
  const id = TurnItemId.make("command");
  const now = DateTime.makeUnsafe("2026-01-01T00:00:00Z");
  const passphrase = "synthetic orchard copy";
  const title = "Orchard inventory";
  const data = "Counted seven pears <img src=/must-not-load>";
  const writer = createThreadVault(
    threadVaultStorage,
    webVaultCrypto,
    { environmentId: EnvironmentId.make("offline"), threadId },
    async () =>
      AsyncResult.success({
        threadId,
        title,
        updatedAt: now,
        items: [
          {
            position: 0,
            visibility: "local",
            sourceThreadId: threadId,
            sourceItemId: id,
            item: {
              type: "command_execution",
              id,
              threadId,
              ordinal: 0,
              runId: null,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              status: "completed",
              title: null,
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              input: "count",
              output: data,
            },
          },
        ],
      }),
  );
  await writer.start();
  await writer.unlock(passphrase, passphrase);
  expect(writer.read().saved).toBe(true);
  writer.lock();
  const stored = await threadVaultStorage.read();
  expect(stored).not.toContain(title);
  expect(stored).not.toContain(data);
  expect(stored).not.toContain(passphrase);
  await expect(threadVaultStorage.replace(null, "stale")).rejects.toThrow();
  expect(await threadVaultStorage.read()).toEqual(stored);

  await using _screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <ThreadVaultDialogHost />
    </RegistryContext.Provider>,
  );
  openThreadVault(null);
  const dialog = page.getByRole("dialog");
  await expect.element(dialog).toBeVisible();
  await expect.element(dialog.getByText(title, { exact: false })).not.toBeInTheDocument();
  await dialog.getByLabelText("Passphrase").fill(passphrase);
  await dialog.getByRole("button", { name: "Unlock" }).click();
  await dialog.getByRole("searchbox").fill("pears");
  await dialog.getByRole("button", { name: /Orchard inventory/ }).click();
  await expect.element(dialog.getByText(data, { exact: false })).toBeVisible();
  expect(document.querySelector('img[src="/must-not-load"]')).toBeNull();
  window.dispatchEvent(new Event("pagehide"));
  await expect.element(dialog).not.toBeInTheDocument();
  openThreadVault(null);
  await expect.element(dialog.getByLabelText("Passphrase")).toHaveValue("");
  await expect.element(dialog.getByText(title, { exact: false })).not.toBeInTheDocument();
  await expect.element(dialog.getByText(data, { exact: false })).not.toBeInTheDocument();
});

it("keeps private replies offline and immediately locks when the active account changes", async () => {
  const accountId = "test-account";
  const passphrase = "synthetic orchard phrase";
  const title = "Private orchard yield";
  const storage = vaultStorage(privateVaultName(accountId));
  const writer = createThreadVault(
    storage,
    webVaultCrypto,
    null,
    async () => {
      throw new Error("unexpected transcript read");
    },
    {
      accountId,
      run: async () =>
        AsyncResult.success([{ kind: "assistant_message", text: "Seven trees" }] as const),
    },
  );
  await writer.start();
  await writer.unlock(passphrase, passphrase);
  writer.compose({
    environmentId: EnvironmentId.make("offline"),
    projectId: ProjectId.make("trees"),
    provider: "codex",
    workspaceRoot: "/synthetic",
  });
  writer.setPrompt(title);
  await writer.send();
  writer.lock();
  expect(await storage.read()).not.toContain(title);
  await using _screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <ThreadVaultDialogHost />
    </RegistryContext.Provider>,
  );
  appAtomRegistry.set(managedRelaySessionAtom, {
    accountId,
    readClerkToken: () => Effect.succeed(null),
    signIn: Effect.succeedNone,
  });
  openThreadVault("private");
  const dialog = page.getByRole("dialog");
  try {
    await expect.element(dialog.getByText(title, { exact: false })).not.toBeInTheDocument();
    await dialog.getByLabelText("Passphrase", { exact: true }).fill(passphrase);
    await dialog.getByRole("button", { name: "Unlock" }).click();
    await dialog.getByRole("button", { name: /Private orchard yield/ }).click();
    await expect.element(dialog.getByText("Seven trees")).toBeVisible();
    await dialog.getByRole("searchbox").fill("trees");
    appAtomRegistry.set(managedRelaySessionAtom, null);
    await expect.element(dialog.getByText("Seven trees")).not.toBeInTheDocument();
    await expect.element(dialog.getByRole("searchbox")).not.toBeInTheDocument();
    await expect.element(dialog.getByLabelText("Passphrase", { exact: true })).toHaveValue("");
  } finally {
    appAtomRegistry.set(managedRelaySessionAtom, null);
    closeThreadVault();
  }
});
