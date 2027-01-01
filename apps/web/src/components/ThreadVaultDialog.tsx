import {
  createThreadVault,
  privateVaultName,
  vaultMessages as labels,
  vaultEntryLabel,
  vaultPage,
  webVaultCrypto,
  type ThreadVault,
} from "@t3tools/client-runtime/thread-vault";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { managedRelaySessionAtom } from "@t3tools/client-runtime/relay";
import { useAtomValue } from "@effect/atom-react";
import { useMessages } from "gt-react";
import { LockIcon } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";

import { useProjects } from "../state/entities";
import { Textarea } from "./ui/textarea";
import { threadVaultStorage, vaultStorage } from "../lib/threadVaultStorage";
import { environmentPresentations } from "../state/presentation";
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

type VaultSource = ScopedThreadRef | "private" | null;

export default function ThreadVaultDialog({ source }: { source: VaultSource }) {
  const accountId = useAtomValue(managedRelaySessionAtom)?.accountId ?? null;
  return (
    <VaultSession
      key={source === "private" ? privateVaultName(accountId) : "copies"}
      source={source}
      accountId={accountId}
    />
  );
}

function VaultSession({ source, accountId }: { source: VaultSource; accountId: string | null }) {
  const privateMode = source === "private";
  const run = useAtomCommand(orchestrationEnvironment.privateTurn, {
    reportFailure: false,
    reportDefect: false,
  });
  const m = useMessages();
  const load = useAtomCommand(orchestrationEnvironment.threadTranscript, {
    reportFailure: false,
    reportDefect: false,
  });
  const [vault] = useState(() =>
    privateMode
      ? createThreadVault(vaultStorage(privateVaultName(accountId)), webVaultCrypto, null, load, {
          accountId,
          run,
        })
      : createThreadVault(threadVaultStorage, webVaultCrypto, source, load),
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
          <DialogTitle>
            {m(privateMode ? labels.private : view.saving ? labels.save : labels.title)}
          </DialogTitle>
          <DialogDescription>
            {m(privateMode ? labels.privateHelp : view.saving ? labels.notice : labels.local)}
          </DialogDescription>
        </DialogHeader>
        {view.phase === "open" ? (
          <VaultReader vault={vault} />
        ) : (
          <DialogPanel>
            {privateMode && (
              <p>
                {m(labels.local)} {accountId && m(labels.account)}
              </p>
            )}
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
                {creating && (
                  <p>{m(vault.privateMode ? labels.privateGuidance : labels.guidance)}</p>
                )}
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
                  {m(
                    creating
                      ? privateMode
                        ? labels.privateCreate
                        : labels.create
                      : view.saving
                        ? labels.unlockSave
                        : labels.unlock,
                  )}
                </Button>
              </form>
            )}
          </DialogPanel>
        )}
      </DialogPopup>
    </Dialog>
  );
}

function revealLatestReply(element: HTMLDivElement | null) {
  element?.scrollIntoView({ block: "nearest" });
}

function VaultReader({ vault }: { vault: ThreadVault }) {
  const m = useMessages();
  const view = useSyncExternalStore(vault.subscribe, vault.read);
  const { selected, rows, more } = vaultPage(view);
  const active = Boolean(view.target);
  const environments = useAtomValue(environmentPresentations.presentationsAtom);
  const canSend = useAtomValue(
    orchestrationEnvironment.privateTurnPermissionAtom(view.target?.environmentId ?? null),
  );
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
        {view.target && (
          <p className="truncate text-xs text-muted-foreground" dir="auto">
            {view.target.provider === "codex" ? "Codex" : "Claude Code"} ·{" "}
            {environments.get(view.target.environmentId)?.entry.target.label ??
              view.target.environmentId}{" "}
            · {view.target.workspaceRoot}
          </p>
        )}
        {selected && <h3 className="truncate font-medium">{selected.title}</h3>}
        {(!active || selected) && (
          <Input
            nativeInput
            type="search"
            placeholder={m(vault.privateMode ? labels.privateSearch : labels.search)}
            aria-label={m(vault.privateMode ? labels.privateSearch : labels.search)}
            value={view.query}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => vault.search(event.currentTarget.value)}
          />
        )}
      </div>
      <DialogPanel key={view.selected}>
        {vault.privateMode && !active && !view.query && <PrivateProjects vault={vault} />}
        {rows.length === 0 && (!vault.privateMode || view.query) && (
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
        {active && !view.query && selected && (
          <div key={"end-" + selected.entries.length} ref={revealLatestReply} />
        )}
        {more && (
          <Button variant="outline" onClick={vault.showMore}>
            {m(labels.more)}
          </Button>
        )}
      </DialogPanel>
      {active && !view.confirming && (
        <div className="space-y-2 px-6 pb-3">
          {view.running ? (
            <p role="status" className="text-sm">
              {m(labels.privateRunning)}
            </p>
          ) : view.unsaved ? (
            <Button onClick={() => void vault.saveReply()}>{m(labels.privateRetry)}</Button>
          ) : !canSend ? (
            <p className="text-sm">{m(labels.privateUnavailable)}</p>
          ) : (
            <>
              {selected?.pending && !view.error && (
                <p className="text-sm">{m(labels.privateMissing)}</p>
              )}
              <div className="flex items-end gap-2">
                <Textarea
                  rows={2}
                  value={view.prompt}
                  aria-label={m(labels.privatePrompt)}
                  autoComplete="off"
                  spellCheck={false}
                  autoCorrect="off"
                  placeholder={m(labels.privatePrompt)}
                  onChange={(event) => vault.setPrompt(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Enter" &&
                      !event.shiftKey &&
                      !event.nativeEvent.isComposing
                    ) {
                      event.preventDefault();
                      void vault.send();
                    }
                  }}
                />
                <Button disabled={!view.prompt.trim()} onClick={() => void vault.send()}>
                  {m(labels.privateSend)}
                </Button>
              </div>
            </>
          )}
        </div>
      )}
      <DialogFooter>
        {view.confirming ? (
          <>
            <p className="text-sm">
              {m(vault.privateMode ? labels.privateWarning : labels.warning)}
            </p>
            <Button variant="outline" onClick={vault.cancelRemoval}>
              {m(labels.cancel)}
            </Button>
            <Button variant="destructive" onClick={() => void vault.remove()}>
              {m(vault.privateMode ? labels.privateRemove : labels.remove)}
            </Button>
          </>
        ) : (
          <>
            {(selected || active) && !view.running && !view.unsaved && (
              <Button variant="outline" onClick={() => vault.select(null)}>
                {m(vault.privateMode ? labels.privateBack : labels.back)}
              </Button>
            )}
            {selected && !view.running && !view.unsaved && (
              <Button variant="ghost" onClick={() => void vault.remove()}>
                {m(vault.privateMode ? labels.privateRemove : labels.remove)}
              </Button>
            )}
            <Button
              onClick={() => {
                vault.lock();
                closeThreadVault();
              }}
            >
              <LockIcon />
              {m(labels.lock)}
            </Button>
          </>
        )}
      </DialogFooter>
    </>
  );
}

function PrivateProjects({ vault }: { vault: ThreadVault }) {
  const m = useMessages();
  const projects = useProjects();
  const environments = useAtomValue(environmentPresentations.presentationsAtom);
  return (
    <div className="space-y-2 pb-3">
      <h3 className="text-sm font-medium">{m(labels.privateNew)}</h3>
      {!projects.length && (
        <p className="text-sm text-muted-foreground">{m(labels.privateUnavailable)}</p>
      )}
      {projects.map(({ id, environmentId, workspaceRoot, title }) => (
        <div className="flex items-center gap-2" key={environmentId + ":" + id}>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm">{title}</p>
            <p className="truncate text-xs text-muted-foreground" dir="auto">
              {environments.get(environmentId)?.entry.target.label ?? environmentId} ·{" "}
              {workspaceRoot}
            </p>
          </div>
          {(["codex", "claudeAgent"] as const).map((provider) => (
            <Button
              key={provider}
              variant="outline"
              onClick={() =>
                vault.compose({ environmentId, projectId: id, workspaceRoot, provider })
              }
            >
              {provider === "codex" ? "Codex" : "Claude Code"}
            </Button>
          ))}
        </div>
      ))}
    </div>
  );
}
