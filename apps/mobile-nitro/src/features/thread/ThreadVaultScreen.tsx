import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  createThreadVault,
  privateVaultName,
  vaultMessages as labels,
  vaultEntryLabel,
  vaultPage,
  type ThreadVault,
} from "@t3tools/client-runtime/thread-vault";
import { useAtomValue } from "@effect/atom-react";
import { managedRelaySessionAtom } from "@t3tools/client-runtime/relay";
import { environmentProjects } from "../../state/threads.ts";
import { mobileVaultCrypto, mobileVaultFiles } from "@t3tools/client-runtime/thread-vault/mobile";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";
import { useEffect, useState, useSyncExternalStore } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { useIsFocused } from "../../lib/screenState.ts";
import { currentAppState, onAppStateChange } from "../../platform/deviceSignals.ts";
import { t3Platform } from "../../platform/native.ts";
import type { DetailRoutes } from "../../routes.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { orchestrationEnvironment } from "../../state/orchestration.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { FieldRow } from "../settings/controls.tsx";

const storage = mobileVaultFiles(
  async (file) => (await t3Platform().readDocumentFile(file)) ?? null,
  (file, value) => t3Platform().writeDocumentFile(file, value),
);

export function ThreadVaultScreen() {
  const source = useRoute().params as DetailRoutes["ThreadVault"];
  const accountId = useAtomValue(managedRelaySessionAtom)?.accountId ?? null;
  return <VaultSession key={privateVaultName(accountId)} source={source} accountId={accountId} />;
}

function VaultSession({
  source,
  accountId,
}: {
  source: DetailRoutes["ThreadVault"];
  accountId: string | null;
}) {
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation();
  const projects = useAtomValue(environmentProjects.projectsAtom);
  const privateMode = source && "private" in source;
  const active = useSyncExternalStore(onAppStateChange, currentAppState) === "active";
  const focused = useIsFocused();
  const [vault] = useState(() =>
    createThreadVault(
      storage(privateMode ? privateVaultName(accountId) + ".enc" : "thread-vault.enc"),
      mobileVaultCrypto((n) => new Uint8Array(t3Platform().randomBytes(n))),
      source && "threadId" in source ? source : null,
      (input, { signal }) =>
        runAtomCommand(appAtomRegistry, orchestrationEnvironment.threadTranscript, input, {
          signal,
          reportFailure: false,
          reportDefect: false,
        }),
      privateMode
        ? {
            accountId,
            run: (input, { signal }) =>
              runAtomCommand(appAtomRegistry, orchestrationEnvironment.privateTurn, input, {
                signal,
                reportFailure: false,
                reportDefect: false,
              }),
          }
        : undefined,
    ),
  );
  const view = useSyncExternalStore(vault.subscribe, vault.read);
  const environments = useAtomValue(environmentPresentations.presentationsAtom);
  const canSend = useAtomValue(
    orchestrationEnvironment.privateTurnPermissionAtom(view.target?.environmentId ?? null),
  );
  // Release decrypted data on app or navigation blur.
  useEffect(() => {
    if (active && focused) void vault.start();
    return vault.lock;
  }, [vault, active, focused]);
  if (!active || !focused) return null;
  const { selected, rows, more } = vaultPage(view);
  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <ScrollPage
        key={view.selected}
        gap={16}
        paddingTop={16}
        paddingBottom={24}
        paddingHorizontal={20}
      >
        {privateMode && (
          <Text color={theme.foreground} numberOfLines={0}>
            {m(labels.privateHelp)} {accountId ? m(labels.account) : ""}
          </Text>
        )}
        {view.saving && (
          <Text fontSize={14} color={theme.foreground} numberOfLines={0}>
            {m(labels.notice)} {m(labels.limit)}
          </Text>
        )}
        <Text fontSize={14} color={theme.muted} numberOfLines={0}>
          {m(labels.local)}
        </Text>
        {view.error && (
          <Text fontSize={14} color={theme.danger} numberOfLines={0}>
            {m(labels[view.error])}
          </Text>
        )}
        {view.phase === "empty" && (
          <Text color={theme.foreground} numberOfLines={0}>
            {m(labels.empty)}
          </Text>
        )}
        {(view.phase === "busy" || view.phase === "loading") && (
          <Text color={theme.foreground}>{m(labels.working)}</Text>
        )}
        {(view.phase === "locked" || view.phase === "create") && <UnlockForm vault={vault} />}
        {view.phase === "open" && (
          <>
            {view.saved && (
              <Text color={theme.foreground} numberOfLines={0}>
                {m(labels.saved)}
              </Text>
            )}
            {(selected || view.target) && !view.running && !view.unsaved && (
              <Button
                label={m(privateMode ? labels.privateBack : labels.back)}
                onPress={() => vault.select(null)}
              />
            )}
            <Button
              tone="primary"
              label={m(labels.lock)}
              onPress={() => {
                vault.lock();
                navigation.goBack();
              }}
            />
            {selected && (
              <Text fontSize={18} color={theme.foreground} numberOfLines={0}>
                {selected.title}
              </Text>
            )}
            {view.target && (
              <Text color={theme.foreground} numberOfLines={0}>
                {view.target.provider === "codex" ? "Codex" : "Claude Code"} ·{" "}
                {environments.get(view.target.environmentId)?.entry.target.label ??
                  view.target.environmentId}{" "}
                · {view.target.workspaceRoot}
              </Text>
            )}
            {privateMode && !view.target && !view.query && (
              <>
                <Text color={theme.foreground} numberOfLines={0}>
                  {m(labels.privateNew)}
                </Text>
                {!projects.length && (
                  <Text color={theme.foreground} numberOfLines={0}>
                    {m(labels.privateUnavailable)}
                  </Text>
                )}
                {projects.map(({ id, environmentId, workspaceRoot, title }) => (
                  <View layout={{ gap: 8 }} key={environmentId + ":" + id}>
                    <Text color={theme.foreground} numberOfLines={0}>
                      {title} ·{" "}
                      {environments.get(environmentId)?.entry.target.label ?? environmentId} ·{" "}
                      {workspaceRoot}
                    </Text>
                    {(["codex", "claudeAgent"] as const).map((provider) => (
                      <Button
                        key={provider}
                        label={provider === "codex" ? "Codex" : "Claude Code"}
                        onPress={() =>
                          vault.compose({ projectId: id, environmentId, workspaceRoot, provider })
                        }
                      />
                    ))}
                  </View>
                ))}
              </>
            )}
            {(!view.target || selected) && (
              <FieldRow
                placeholder={m(privateMode ? labels.privateSearch : labels.search)}
                defaultValue=""
                verbatim
                onChange={vault.search}
              />
            )}
            {rows.length === 0 && (!privateMode || view.query.length > 0) && (
              <Text color={theme.muted} numberOfLines={0}>
                {m(view.copies.length ? labels.none : labels.empty)}
              </Text>
            )}
            {rows.map((row) =>
              "index" in row ? (
                <Button
                  key={row.index}
                  label={row.title + " · " + new Date(row.savedAt).toLocaleString()}
                  onPress={() => vault.select(row.index)}
                />
              ) : (
                <View key={row.position} layout={{ gap: 4 }}>
                  <Text fontSize={12} color={theme.muted}>
                    {vaultEntryLabel(row.kind, m)}
                  </Text>
                  <Text fontSize={14} color={theme.foreground} numberOfLines={0}>
                    {row.text}
                  </Text>
                </View>
              ),
            )}
            {more && <Button label={m(labels.more)} onPress={vault.showMore} />}
            {view.target &&
              !view.confirming &&
              (view.running ? (
                <Text color={theme.foreground} numberOfLines={0}>
                  {m(labels.privateRunning)}
                </Text>
              ) : view.unsaved ? (
                <Button label={m(labels.privateRetry)} onPress={() => void vault.saveReply()} />
              ) : !canSend ? (
                <Text color={theme.foreground} numberOfLines={0}>
                  {m(labels.privateUnavailable)}
                </Text>
              ) : (
                <>
                  {selected?.pending && !view.error && (
                    <Text color={theme.foreground} numberOfLines={0}>
                      {m(labels.privateMissing)}
                    </Text>
                  )}
                  <FieldRow
                    verbatim
                    defaultValue={view.prompt}
                    placeholder={m(labels.privatePrompt)}
                    onChange={vault.setPrompt}
                  />
                  <Button
                    tone="primary"
                    label={m(labels.privateSend)}
                    disabled={!view.prompt.trim()}
                    onPress={() => void vault.send()}
                  />
                </>
              ))}
            {view.confirming && (
              <>
                <Text color={theme.danger} numberOfLines={0}>
                  {m(privateMode ? labels.privateWarning : labels.warning)}
                </Text>
                <Button label={m(labels.cancel)} onPress={vault.cancelRemoval} />
              </>
            )}
            {selected && !view.running && !view.unsaved && (
              <Button
                tone="danger"
                label={m(privateMode ? labels.privateRemove : labels.remove)}
                onPress={() => void vault.remove()}
              />
            )}
          </>
        )}
      </ScrollPage>
    </View>
  );
}

function UnlockForm({ vault }: { vault: ThreadVault }) {
  const m = useMessages();
  const theme = useTheme();
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const { phase, saving } = vault.read();
  const creating = phase === "create";
  return (
    <View layout={{ gap: 16 }}>
      {creating && (
        <Text color={theme.foreground} numberOfLines={0}>
          {m(vault.privateMode ? labels.privateGuidance : labels.guidance)}
        </Text>
      )}
      <FieldRow
        secret
        verbatim
        placeholder={m(labels.password)}
        defaultValue=""
        onChange={setPassword}
      />
      {creating && (
        <FieldRow
          secret
          verbatim
          placeholder={m(labels.confirm)}
          defaultValue=""
          onChange={setConfirmation}
        />
      )}
      <Button
        tone="primary"
        label={m(
          creating
            ? vault.privateMode
              ? labels.privateCreate
              : labels.create
            : saving
              ? labels.unlockSave
              : labels.unlock,
        )}
        onPress={() => void vault.unlock(password, confirmation)}
      />
    </View>
  );
}
