import { RegistryContext } from "@effect/atom-react";
import { createThreadVault, webVaultCrypto } from "@t3tools/client-runtime/thread-vault";
import { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { threadVaultStorage } from "../lib/threadVaultStorage";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { ThreadVaultDialogHost } from "./LazyRootDialogs";
import { openThreadVault } from "./threadVaultDialogStore";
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
