import { useIsFocused, useNavigation } from "@react-navigation/native";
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
import { useProjects } from "../../state/entities";
import { mobileVaultCrypto, mobileVaultFiles } from "@t3tools/client-runtime/thread-vault/mobile";
import { getRandomValues } from "expo-crypto";
import { useMessages } from "gt-react-native";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Platform, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SecretTextInput } from "../../components/ui/SecretTextInput";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useAppActive } from "../../lib/appState";
import { writeFileAtomically } from "../../lib/atomic-file";
import { environmentPresentations } from "../../state/presentation";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useAtomCommand } from "../../state/use-atom-command";

async function vaultFile(name: string) {
  const { File, Paths } = await import("expo-file-system");
  return new File(Paths.document, name);
}
const storage = mobileVaultFiles(
  async (name) => {
    const file = await vaultFile(name);
    return file.exists ? file.text() : null;
  },
  async (name, value) => writeFileAtomically(await vaultFile(name), value),
);

export function ThreadVaultSheet() {
  const accountId = useAtomValue(managedRelaySessionAtom)?.accountId ?? null;
  return <VaultSession key={privateVaultName(accountId)} accountId={accountId} />;
}

function VaultSession({ accountId }: { accountId: string | null }) {
  const m = useMessages();
  const projects = useProjects();
  const run = useAtomCommand(orchestrationEnvironment.privateTurn, {
    reportFailure: false,
    reportDefect: false,
  });
  const navigation = useNavigation();
  const active = useAppActive();
  const focused = useIsFocused();
  const insets = useSafeAreaInsets();
  const [vault] = useState(() =>
    createThreadVault(
      storage(privateVaultName(accountId) + ".enc"),
      mobileVaultCrypto((n) => getRandomValues(new Uint8Array(n))),
      accountId,
      run,
    ),
  );
  const view = useSyncExternalStore(vault.subscribe, vault.read);
  const environments = useAtomValue(environmentPresentations.presentationsAtom);
  const permitted = useAtomValue(
    orchestrationEnvironment.privateTurnPermissionAtom(view.target?.environmentId ?? null),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release decrypted data on app or navigation blur.
  useEffect(() => {
    if (active && focused) void vault.start();
    return vault.lock;
  }, [vault, active, focused]);
  if (!active || !focused) return null;
  const title = m(labels.title);
  function close() {
    vault.lock();
    navigation.goBack();
  }
  const environment = view.target && environments.get(view.target.environmentId);
  const page = vaultPage(view, permitted, environment?.connection.phase);
  const { selected, rows } = page;
  const content = (
    <ScrollView
      key={view.selected}
      nestedScrollEnabled
      className="flex-1"
      contentInsetAdjustmentBehavior={Platform.OS === "ios" ? "automatic" : "never"}
      contentContainerClassName="gap-4 px-5 pt-4"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
    >
      <Text className="text-sm text-foreground">
        {m(labels.help)} {accountId && m(labels.account)}
      </Text>
      <Text className="text-sm text-foreground-muted">{m(labels.local)}</Text>
      {view.error && (
        <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
          {m(labels[view.error])}
        </Text>
      )}
      {(view.phase === "busy" || view.phase === "loading") && <Text>{m(labels.working)}</Text>}
      {(view.phase === "locked" || view.phase === "create") && <UnlockForm vault={vault} />}
      {view.phase === "open" && (
        <>
          <View className="flex-row gap-2">
            {page.canLeave && <Button label={m(labels.back)} onPress={() => vault.select(null)} />}
            <Button tone="primary" label={m(labels.lock)} onPress={close} />
          </View>
          {selected && <Text className="text-lg font-semibold">{selected.title}</Text>}
          {view.target && (
            <Text className="text-sm text-foreground">
              {privateProviderNames[view.target.provider]} ·{" "}
              {environment?.entry.target.label ?? view.target.environmentId} ·{" "}
              {view.target.workspaceRoot}
            </Text>
          )}
          {page.showProjects && (
            <>
              <Text className="text-sm text-foreground">{m(labels.new)}</Text>
              {!projects.length && (
                <Text className="text-sm text-foreground">{m(labels.offline)}</Text>
              )}
              {projects.map(({ id, environmentId, workspaceRoot, title }) => (
                <View className="gap-2" key={environmentId + ":" + id}>
                  <Text className="text-sm text-foreground">
                    {title} · {environments.get(environmentId)?.entry.target.label ?? environmentId}{" "}
                    · {workspaceRoot}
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
            <AppTextInput
              placeholder={m(labels.search)}
              accessibilityLabel={m(labels.search)}
              value={view.query}
              onChangeText={vault.search}
              autoCorrect={false}
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
              importantForAutofill="no"
            />
          )}
          {page.noMatches && <Text>{m(labels.none)}</Text>}
          {rows.map((row) =>
            "index" in row ? (
              <Button
                key={row.index}
                label={row.title + " · " + new Date(row.savedAt).toLocaleString()}
                onPress={() => vault.select(row.index)}
              />
            ) : (
              <View key={row.position} className="gap-1">
                <Text className="text-xs text-foreground-muted capitalize">
                  {m(vaultEntryLabels[row.kind])}
                </Text>
                <Text selectable className="text-sm text-foreground">
                  {row.text}
                </Text>
              </View>
            ),
          )}
          {page.more && <Button label={m(labels.more)} onPress={vault.showMore} />}
          {page.notice && <Text className="text-sm text-foreground">{m(page.notice)}</Text>}
          {page.showRetry && (
            <Button label={m(labels.retry)} onPress={() => void vault.saveReply()} />
          )}
          {page.showPrompt && (
            <>
              <AppTextInput
                multiline
                value={view.prompt}
                onChangeText={vault.setPrompt}
                accessibilityLabel={m(labels.prompt)}
                placeholder={m(labels.prompt)}
                autoCorrect={false}
                spellCheck={false}
                autoComplete="off"
                importantForAutofill="no"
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
              <Text>{m(labels.warning)}</Text>
              <Button label={m(labels.cancel)} onPress={vault.cancelRemoval} />
            </>
          )}
          {selected && page.canLeave && (
            <Button tone="danger" label={m(labels.remove)} onPress={() => void vault.remove()} />
          )}
        </>
      )}
    </ScrollView>
  );
  if (Platform.OS === "ios")
    return (
      <View collapsable={false} className="flex-1 bg-sheet">
        <SheetHeader presentation="native" title={title} onClose={close} />
        {content}
      </View>
    );
  return (
    <View collapsable={false} className="flex-1 bg-header">
      <AppBar sheet title={title} hideBottomBorder onBack={close} />
      <ScreenContent>{content}</ScreenContent>
    </View>
  );
}

function UnlockForm({ vault }: { vault: ThreadVault }) {
  const m = useMessages();
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const creating = vault.read().phase === "create";
  return (
    <>
      {creating && <Text>{m(labels.guidance)}</Text>}
      <SecretTextInput
        editable
        placeholder={m(labels.password)}
        accessibilityLabel={m(labels.password)}
        value={password}
        onChangeText={setPassword}
        onSubmitEditing={(value) => {
          if (!creating) void vault.unlock(value, "");
        }}
      />
      {creating && (
        <SecretTextInput
          editable
          placeholder={m(labels.confirm)}
          accessibilityLabel={m(labels.confirm)}
          value={confirmation}
          onChangeText={setConfirmation}
          onSubmitEditing={(value) => void vault.unlock(password, value)}
        />
      )}
      <Button
        tone="primary"
        label={m(creating ? labels.create : labels.unlock)}
        onPress={() => void vault.unlock(password, confirmation)}
      />
    </>
  );
}
