import {
  createThreadVault,
  privateProviderNames,
  privateProviders,
  privateVaultName,
  vaultMessages as labels,
  vaultEntryLabels,
  vaultPage,
  webVaultCrypto,
  type ThreadVault,
  type VaultView,
} from "@t3tools/client-runtime/thread-vault";
import { managedRelaySessionAtom } from "@t3tools/client-runtime/relay";
import { useAtomValue } from "@effect/atom-react";
import { useMessages } from "gt-react";
import { LockIcon } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";

import { useProjects } from "../state/entities";
import { Textarea } from "./ui/textarea";
import { vaultStorage } from "../lib/threadVaultStorage";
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

export default function ThreadVaultDialog() {
  const accountId = useAtomValue(managedRelaySessionAtom)?.accountId ?? null;
  return <VaultSession key={privateVaultName(accountId)} accountId={accountId} />;
}

function VaultSession({ accountId }: { accountId: string | null }) {
  const run = useAtomCommand(orchestrationEnvironment.privateTurn, {
    reportFailure: false,
    reportDefect: false,
  });
  const m = useMessages();
  const [vault] = useState(() =>
    createThreadVault(vaultStorage(privateVaultName(accountId)), webVaultCrypto, accountId, run),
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
          <DialogTitle>{m(labels.title)}</DialogTitle>
          <DialogDescription>{m(labels.help)}</DialogDescription>
        </DialogHeader>
        {view.phase === "open" ? (
          <VaultReader vault={vault} view={view} />
        ) : (
          <DialogPanel>
            <p>
              {m(labels.local)} {accountId && m(labels.account)}
            </p>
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
                  {m(creating ? labels.create : labels.unlock)}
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

function VaultReader({ vault, view }: { vault: ThreadVault; view: VaultView }) {
  const m = useMessages();
  const environments = useAtomValue(environmentPresentations.presentationsAtom);
  const permitted = useAtomValue(
    orchestrationEnvironment.privateTurnPermissionAtom(view.target?.environmentId ?? null),
  );
  const environment = view.target && environments.get(view.target.environmentId);
  const page = vaultPage(view, permitted, environment?.connection.phase);
  const { selected, rows } = page;
  return (
    <>
      <div className="space-y-2 px-6 pb-3">
        {view.error && (
          <p role="alert" className="text-sm text-destructive">
            {m(labels[view.error])}
          </p>
        )}
        {view.target && (
          <p className="truncate text-xs text-muted-foreground" dir="auto">
            {privateProviderNames[view.target.provider]} ·{" "}
            {environment?.entry.target.label ?? view.target.environmentId} ·{" "}
            {view.target.workspaceRoot}
          </p>
        )}
        {selected && <h3 className="truncate font-medium">{selected.title}</h3>}
        {page.canSearch && (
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
        )}
      </div>
      <DialogPanel key={view.selected}>
        {page.showProjects && <PrivateProjects vault={vault} />}
        {page.noMatches && <p className="text-muted-foreground">{m(labels.none)}</p>}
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
                {m(vaultEntryLabels[row.kind])}
              </div>
              <div className="select-text text-sm wrap-anywhere whitespace-pre-wrap">
                {row.text}
              </div>
            </div>
          ),
        )}
        {!view.query && selected && (
          <div key={"end-" + selected.entries.length} ref={revealLatestReply} />
        )}
        {page.more && (
          <Button variant="outline" onClick={vault.showMore}>
            {m(labels.more)}
          </Button>
        )}
      </DialogPanel>
      {view.target && !view.confirming && (
        <div className="space-y-2 px-6 pb-3">
          {page.notice && (
            <p role="status" className="text-sm">
              {m(page.notice)}
            </p>
          )}
          {page.showRetry && (
            <Button onClick={() => void vault.saveReply()}>{m(labels.retry)}</Button>
          )}
          {page.showPrompt && (
            <div className="flex items-end gap-2">
              <Textarea
                rows={2}
                value={view.prompt}
                aria-label={m(labels.prompt)}
                autoComplete="off"
                spellCheck={false}
                autoCorrect="off"
                placeholder={m(labels.prompt)}
                onChange={(event) => vault.setPrompt(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    void vault.send();
                  }
                }}
              />
              <Button disabled={!view.prompt.trim()} onClick={() => void vault.send()}>
                {m(labels.send)}
              </Button>
            </div>
          )}
        </div>
      )}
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
            {page.canLeave && (
              <Button variant="outline" onClick={() => vault.select(null)}>
                {m(labels.back)}
              </Button>
            )}
            {selected && page.canLeave && (
              <Button variant="ghost" onClick={() => void vault.remove()}>
                {m(labels.remove)}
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
      <h3 className="text-sm font-medium">{m(labels.new)}</h3>
      {!projects.length && <p className="text-sm text-muted-foreground">{m(labels.offline)}</p>}
      {projects.map(({ id, environmentId, workspaceRoot, title }) => (
        <div className="flex items-center gap-2" key={environmentId + ":" + id}>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm">{title}</p>
            <p className="truncate text-xs text-muted-foreground" dir="auto">
              {environments.get(environmentId)?.entry.target.label ?? environmentId} ·{" "}
              {workspaceRoot}
            </p>
          </div>
          {privateProviders.map((provider) => (
            <Button
              key={provider}
              variant="outline"
              onClick={() =>
                vault.compose({ environmentId, projectId: id, workspaceRoot, provider })
              }
            >
              {privateProviderNames[provider]}
            </Button>
          ))}
        </div>
      ))}
    </div>
  );
}
