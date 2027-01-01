import { type StaticScreenProps, useIsFocused, useNavigation } from "@react-navigation/native";
import {
  createThreadVault,
  vaultMessages as labels,
  vaultEntryLabel,
  vaultPage,
  type ThreadVault,
} from "@t3tools/client-runtime/thread-vault";
import { mobileVaultCrypto, mobileVaultStorage } from "@t3tools/client-runtime/thread-vault/mobile";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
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
import { orchestrationEnvironment } from "../../state/orchestration";
import { useAtomCommand } from "../../state/use-atom-command";

async function vaultFile() {
  const { File, Paths } = await import("expo-file-system");
  return new File(Paths.document, "thread-vault.enc");
}

const storage = mobileVaultStorage(
  async () => {
    const file = await vaultFile();
    return file.exists ? file.text() : null;
  },
  async (value) => writeFileAtomically(await vaultFile(), value),
);

export function ThreadVaultSheet({ route }: StaticScreenProps<ScopedThreadRef | undefined>) {
  const m = useMessages();
  const navigation = useNavigation();
  const active = useAppActive();
  const focused = useIsFocused();
  const insets = useSafeAreaInsets();
  const load = useAtomCommand(orchestrationEnvironment.threadTranscript, {
    reportFailure: false,
    reportDefect: false,
  });
  const [vault] = useState(() =>
    createThreadVault(
      storage,
      mobileVaultCrypto((n) => getRandomValues(new Uint8Array(n))),
      route.params ?? null,
      load,
    ),
  );
  const view = useSyncExternalStore(vault.subscribe, vault.read);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release decrypted data on app or navigation blur.
  useEffect(() => {
    if (active && focused) void vault.start();
    return vault.lock;
  }, [vault, active, focused]);
  if (!active || !focused) return null;
  const title = m(view.saving ? labels.save : labels.title);
  function close() {
    vault.lock();
    navigation.goBack();
  }
  const { selected, rows, more } = vaultPage(view);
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
      {view.saving && (
        <Text className="text-sm text-foreground">
          {m(labels.notice)} {m(labels.limit)}
        </Text>
      )}
      <Text className="text-sm text-foreground-muted">{m(labels.local)}</Text>
      {view.error && (
        <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
          {m(labels[view.error])}
        </Text>
      )}
      {view.phase === "empty" && <Text>{m(labels.empty)}</Text>}
      {(view.phase === "busy" || view.phase === "loading") && <Text>{m(labels.working)}</Text>}
      {(view.phase === "locked" || view.phase === "create") && <UnlockForm vault={vault} />}
      {view.phase === "open" && (
        <>
          {view.saved && <Text>{m(labels.saved)}</Text>}
          <View className="flex-row gap-2">
            {selected && <Button label={m(labels.back)} onPress={() => vault.select(null)} />}
            <Button tone="primary" label={m(labels.lock)} onPress={close} />
          </View>
          {selected && <Text className="text-lg font-semibold">{selected.title}</Text>}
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
          {rows.length === 0 && <Text>{m(view.copies.length ? labels.none : labels.empty)}</Text>}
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
                  {vaultEntryLabel(row.kind, m)}
                </Text>
                <Text selectable className="text-sm text-foreground">
                  {row.text}
                </Text>
              </View>
            ),
          )}
          {more && <Button label={m(labels.more)} onPress={vault.showMore} />}
          {view.confirming && (
            <>
              <Text>{m(labels.warning)}</Text>
              <Button label={m(labels.cancel)} onPress={vault.cancelRemoval} />
            </>
          )}
          {selected && (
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
  const { phase, saving } = vault.read();
  const creating = phase === "create";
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
        label={m(creating ? labels.create : saving ? labels.unlockSave : labels.unlock)}
        onPress={() => void vault.unlock(password, confirmation)}
      />
    </>
  );
}
