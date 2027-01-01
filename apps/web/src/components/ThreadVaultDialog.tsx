import {
  createThreadVault,
  vaultMessages as labels,
  vaultEntryLabel,
  vaultPage,
  webVaultCrypto,
  type ThreadVault,
} from "@t3tools/client-runtime/thread-vault";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useMessages } from "gt-react";
import { LockIcon } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";

import { threadVaultStorage } from "../lib/threadVaultStorage";
import { orchestrationEnvironment } from "../state/orchestration";
import { useAtomCommand } from "../state/use-atom-command";
import { closeThreadVault } from "./threadVaultDialogStore";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";

export default function ThreadVaultDialog({ source }: { source: ScopedThreadRef | null }) {
  const m = useMessages();
  const load = useAtomCommand(orchestrationEnvironment.threadTranscript, {
    reportFailure: false,
    reportDefect: false,
  });
  const [vault] = useState(() =>
    createThreadVault(threadVaultStorage, webVaultCrypto, source, load),
  );
  const view = useSyncExternalStore(vault.subscribe, vault.read);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release decrypted state and abort outstanding work when the document leaves the foreground.
  useEffect(() => {
    void vault.start();
    function close() {
      vault.lock();
      closeThreadVault();
    }
    function onVisibilityChange() {
      if (document.hidden) close();
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", close);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", close);
      vault.lock();
    };
  }, [vault]);

  const creating = view.phase === "create";
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) closeThreadVault();
      }}
    >
      <DialogPopup className={view.phase === "open" ? "sm:max-w-2xl" : "sm:max-w-md"}>
        <DialogHeader>
          <DialogTitle>{m(view.saving ? labels.save : labels.title)}</DialogTitle>
          <DialogDescription>{m(view.saving ? labels.notice : labels.local)}</DialogDescription>
        </DialogHeader>
        {view.phase === "open" ? (
          <VaultReader vault={vault} />
        ) : (
          <DialogPanel>
            {view.saving && (
              <p className="text-muted-foreground">
                {m(labels.limit)} {m(labels.local)}
              </p>
            )}
            {view.phase === "empty" && <p>{m(labels.empty)}</p>}
            {(view.phase === "loading" || view.phase === "busy") && (
              <p role="status">{m(labels.working)}</p>
            )}
            {view.error && (
              <p className="text-destructive" role="alert">
                {m(labels[view.error])}
              </p>
            )}
            {(creating || view.phase === "locked") && (
              <form
                className="space-y-3"
                autoComplete="off"
                onSubmit={(event) => {
                  event.preventDefault();
                  const data = new FormData(event.currentTarget);
                  void vault.unlock(
                    String(data.get("passphrase")),
                    String(data.get("confirmation") ?? ""),
                  );
                }}
              >
                {creating && <p>{m(labels.guidance)}</p>}
                <Input
                  nativeInput
                  type="password"
                  name="passphrase"
                  autoComplete="off"
                  aria-label={m(labels.password)}
                  placeholder={m(labels.password)}
                  required
                />
                {creating && (
                  <Input
                    nativeInput
                    type="password"
                    name="confirmation"
                    autoComplete="off"
                    aria-label={m(labels.confirm)}
                    placeholder={m(labels.confirm)}
                    required
                  />
                )}
                <Button type="submit" className="w-full">
                  {m(creating ? labels.create : view.saving ? labels.unlockSave : labels.unlock)}
                </Button>
              </form>
            )}
          </DialogPanel>
        )}
      </DialogPopup>
    </Dialog>
  );
}

function VaultReader({ vault }: { vault: ThreadVault }) {
  const m = useMessages();
  const view = useSyncExternalStore(vault.subscribe, vault.read);
  const { selected, rows, more } = vaultPage(view);
  return (
    <>
      <div className="space-y-2 px-6 pb-3">
        {view.saved && (
          <p role="status" className="text-sm text-muted-foreground">
            {m(labels.saved)}
          </p>
        )}
        {view.error && (
          <p role="alert" className="text-sm text-destructive">
            {m(labels[view.error])}
          </p>
        )}
        {selected && <h3 className="truncate font-medium">{selected.title}</h3>}
        <Input
          nativeInput
          type="search"
          placeholder={m(labels.search)}
          aria-label={m(labels.search)}
          value={view.query}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => vault.search(event.currentTarget.value)}
        />
      </div>
      <DialogPanel key={view.selected}>
        {rows.length === 0 && (
          <p className="text-muted-foreground">
            {m(view.copies.length ? labels.none : labels.empty)}
          </p>
        )}
        {rows.map((row) =>
          "index" in row ? (
            <Button
              key={row.index}
              className="w-full justify-between"
              variant="outline"
              onClick={() => vault.select(row.index)}
            >
              <span className="truncate">{row.title}</span>
              <time className="text-xs text-muted-foreground">
                {new Date(row.savedAt).toLocaleString()}
              </time>
            </Button>
          ) : (
            <div key={row.position} className="space-y-1">
              <div className="text-xs font-medium text-muted-foreground capitalize">
                {vaultEntryLabel(row.kind, m)}
              </div>
              <div className="select-text text-sm wrap-anywhere whitespace-pre-wrap">
                {row.text}
              </div>
            </div>
          ),
        )}
        {more && (
          <Button variant="outline" onClick={vault.showMore}>
            {m(labels.more)}
          </Button>
        )}
      </DialogPanel>
      <DialogFooter>
        {view.confirming ? (
          <>
            <p className="text-sm">{m(labels.warning)}</p>
            <Button variant="outline" onClick={vault.cancelRemoval}>
              {m(labels.cancel)}
            </Button>
            <Button variant="destructive" onClick={() => void vault.remove()}>
              {m(labels.remove)}
            </Button>
          </>
        ) : (
          <>
            {selected && (
              <Button variant="outline" onClick={() => vault.select(null)}>
                {m(labels.back)}
              </Button>
            )}
            {selected && (
              <Button variant="ghost" onClick={() => void vault.remove()}>
                {m(labels.remove)}
              </Button>
            )}
            <Button onClick={closeThreadVault}>
              <LockIcon />
              {m(labels.lock)}
            </Button>
          </>
        )}
      </DialogFooter>
    </>
  );
}
