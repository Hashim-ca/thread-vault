import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  createThreadVault,
  privateProviderNames,
  privateProviders,
  privateVaultName,
  vaultMessages as labels,
  vaultEntryLabels,
  vaultPage,
  type ThreadVault,
} from "@t3tools/client-runtime/thread-vault";
import { useAtomValue } from "@effect/atom-react";
import { managedRelaySessionAtom } from "@t3tools/client-runtime/relay";
import { environmentProjects } from "../../state/threads.ts";
import { mobileVaultCrypto, mobileVaultFiles } from "@t3tools/client-runtime/thread-vault/mobile";
import { useNavigation } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";
import { useEffect, useState, useSyncExternalStore } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { useIsFocused } from "../../lib/screenState.ts";
import { currentAppState, onAppStateChange } from "../../platform/deviceSignals.ts";
import { t3Platform } from "../../platform/native.ts";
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
  const accountId = useAtomValue(managedRelaySessionAtom)?.accountId ?? null;
  return <VaultSession key={privateVaultName(accountId)} accountId={accountId} />;
}

function VaultSession({ accountId }: { accountId: string | null }) {
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation();
  const projects = useAtomValue(environmentProjects.projectsAtom);
  const active = useSyncExternalStore(onAppStateChange, currentAppState) === "active";
  const focused = useIsFocused();
  const [vault] = useState(() =>
    createThreadVault(
      storage(privateVaultName(accountId) + ".enc"),
      mobileVaultCrypto((n) => new Uint8Array(t3Platform().randomBytes(n))),
      accountId,
      (input, { signal }) =>
        runAtomCommand(appAtomRegistry, orchestrationEnvironment.privateTurn, input, {
          signal,
          reportFailure: false,
          reportDefect: false,
        }),
    ),
  );
  const view = useSyncExternalStore(vault.subscribe, vault.read);
  const environments = useAtomValue(environmentPresentations.presentationsAtom);
  const permitted = useAtomValue(
    orchestrationEnvironment.privateTurnPermissionAtom(view.target?.environmentId ?? null),
  );
  // Release decrypted data on app or navigation blur.
  useEffect(() => {
    if (active && focused) void vault.start();
    return vault.lock;
  }, [vault, active, focused]);
  if (!active || !focused) return null;
  const environment = view.target && environments.get(view.target.environmentId);
  const page = vaultPage(view, permitted, environment?.connection.phase);
  const { selected, rows } = page;
  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <ScrollPage
        key={view.selected}
        gap={16}
        paddingTop={16}
        paddingBottom={24}
        paddingHorizontal={20}
      >
        <Text color={theme.foreground} numberOfLines={0}>
          {m(labels.help)} {accountId ? m(labels.account) : ""}
        </Text>
        <Text fontSize={14} color={theme.muted} numberOfLines={0}>
          {m(labels.local)}
        </Text>
        {view.error && (
          <Text fontSize={14} color={theme.danger} numberOfLines={0}>
            {m(labels[view.error])}
          </Text>
        )}
        {(view.phase === "busy" || view.phase === "loading") && (
          <Text color={theme.foreground}>{m(labels.working)}</Text>
        )}
        {(view.phase === "locked" || view.phase === "create") && <UnlockForm vault={vault} />}
        {view.phase === "open" && (
          <>
            {page.canLeave && <Button label={m(labels.back)} onPress={() => vault.select(null)} />}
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
                {privateProviderNames[view.target.provider]} ·{" "}
                {environment?.entry.target.label ?? view.target.environmentId} ·{" "}
                {view.target.workspaceRoot}
              </Text>
            )}
            {page.showProjects && (
              <>
                <Text color={theme.foreground} numberOfLines={0}>
                  {m(labels.new)}
                </Text>
                {!projects.length && (
                  <Text color={theme.foreground} numberOfLines={0}>
                    {m(labels.offline)}
                  </Text>
                )}
                {projects.map(({ id, environmentId, workspaceRoot, title }) => (
                  <View layout={{ gap: 8 }} key={environmentId + ":" + id}>
                    <Text color={theme.foreground} numberOfLines={0}>
                      {title} ·{" "}
                      {environments.get(environmentId)?.entry.target.label ?? environmentId} ·{" "}
                      {workspaceRoot}
                    </Text>
                    {privateProviders.map((provider) => (
                      <Button
                        key={provider}
                        label={privateProviderNames[provider]}
                        onPress={() =>
                          vault.compose({ projectId: id, environmentId, workspaceRoot, provider })
                        }
                      />
                    ))}
                  </View>
                ))}
              </>
            )}
            {page.canSearch && (
              <FieldRow
                placeholder={m(labels.search)}
                defaultValue=""
                verbatim
                onChange={vault.search}
              />
            )}
            {page.noMatches && (
              <Text color={theme.muted} numberOfLines={0}>
                {m(labels.none)}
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
                    {m(vaultEntryLabels[row.kind])}
                  </Text>
                  <Text fontSize={14} color={theme.foreground} numberOfLines={0}>
                    {row.text}
                  </Text>
                </View>
              ),
            )}
            {page.more && <Button label={m(labels.more)} onPress={vault.showMore} />}
            {page.notice && (
              <Text color={theme.foreground} numberOfLines={0}>
                {m(page.notice)}
              </Text>
            )}
            {page.showRetry && (
              <Button label={m(labels.retry)} onPress={() => void vault.saveReply()} />
            )}
            {page.showPrompt && (
              <>
                <FieldRow
                  verbatim
                  defaultValue={view.prompt}
                  placeholder={m(labels.prompt)}
                  onChange={vault.setPrompt}
                />
                <Button
                  tone="primary"
                  label={m(labels.send)}
                  disabled={!view.prompt.trim()}
                  onPress={() => void vault.send()}
                />
              </>
            )}
            {view.confirming && (
              <>
                <Text color={theme.danger} numberOfLines={0}>
                  {m(labels.warning)}
                </Text>
                <Button label={m(labels.cancel)} onPress={vault.cancelRemoval} />
              </>
            )}
            {selected && page.canLeave && (
              <Button tone="danger" label={m(labels.remove)} onPress={() => void vault.remove()} />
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
  const creating = vault.read().phase === "create";
  return (
    <View layout={{ gap: 16 }}>
      {creating && (
        <Text color={theme.foreground} numberOfLines={0}>
          {m(labels.guidance)}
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
        label={m(creating ? labels.create : labels.unlock)}
        onPress={() => void vault.unlock(password, confirmation)}
      />
    </View>
  );
}
