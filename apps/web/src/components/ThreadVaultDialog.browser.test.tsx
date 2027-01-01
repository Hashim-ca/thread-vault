import { RegistryContext } from "@effect/atom-react";
import { managedRelaySessionAtom } from "@t3tools/client-runtime/relay";
import {
  createThreadVault,
  privateVaultName,
  webVaultCrypto,
} from "@t3tools/client-runtime/thread-vault";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { vaultStorage } from "../lib/threadVaultStorage";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { ThreadVaultDialogHost } from "./LazyRootDialogs";
import { closeThreadVault, openThreadVault } from "./threadVaultDialogStore";
import "~/index.css";

it("reads private replies offline, locks on page exit and clears them on account changes", async () => {
  const accountId = "test-account";
  const passphrase = "synthetic orchard phrase";
  const title = "Private orchard yield";
  const storage = vaultStorage(privateVaultName(accountId));
  const tool = "Counted pears <img src=/must-not-load>";
  const writer = createThreadVault(storage, webVaultCrypto, accountId, async () =>
    AsyncResult.success([
      { kind: "command_execution", text: tool },
      { kind: "assistant_message", text: "Seven trees" },
    ] as const),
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
  const stored = await storage.read();
  for (const secret of [title, tool, passphrase]) expect(stored).not.toContain(secret);
  await expect(storage.replace(null, "stale")).rejects.toThrow();
  expect(await storage.read()).toEqual(stored);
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
  openThreadVault();
  const dialog = page.getByRole("dialog");
  try {
    await expect.element(dialog.getByText(title, { exact: false })).not.toBeInTheDocument();
    await dialog.getByLabelText("Passphrase", { exact: true }).fill(passphrase);
    await dialog.getByRole("button", { name: "Unlock" }).click();
    await dialog.getByRole("searchbox").fill("pears");
    await dialog.getByRole("button", { name: /Private orchard yield/ }).click();
    await expect.element(dialog.getByText(tool)).toBeVisible();
    expect(document.querySelector('img[src="/must-not-load"]')).toBeNull();
    await expect.element(dialog.getByText("Seven trees")).toBeVisible();
    window.dispatchEvent(new Event("pagehide"));
    await expect.element(dialog).not.toBeInTheDocument();
    openThreadVault();
    await expect.element(dialog.getByLabelText("Passphrase", { exact: true })).toHaveValue("");
    await expect.element(dialog.getByText("Seven trees")).not.toBeInTheDocument();
    await dialog.getByLabelText("Passphrase", { exact: true }).fill(passphrase);
    await dialog.getByRole("button", { name: "Unlock" }).click();
    await dialog.getByRole("searchbox").fill("trees");
    await expect
      .element(dialog.getByRole("button", { name: /Private orchard yield/ }))
      .toBeVisible();
    appAtomRegistry.set(managedRelaySessionAtom, null);
    await expect.element(dialog.getByText(title, { exact: false })).not.toBeInTheDocument();
    await expect.element(dialog.getByRole("searchbox")).not.toBeInTheDocument();
    await expect.element(dialog.getByLabelText("Passphrase", { exact: true })).toHaveValue("");
  } finally {
    appAtomRegistry.set(managedRelaySessionAtom, null);
    closeThreadVault();
  }
});
