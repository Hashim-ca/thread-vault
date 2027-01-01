import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  createThreadVault,
  vaultMessages as labels,
  vaultEntryLabel,
  vaultPage,
  type ThreadVault,
} from "@t3tools/client-runtime/thread-vault";
import { mobileVaultCrypto, mobileVaultStorage } from "@t3tools/client-runtime/thread-vault/mobile";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";
import { useEffect, useState, useSyncExternalStore } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { useIsFocused } from "../../lib/screenState.ts";
import { currentAppState, onAppStateChange } from "../../platform/deviceSignals.ts";
import { t3Platform } from "../../platform/native.ts";
import type { DetailRoutes } from "../../routes.ts";
import { orchestrationEnvironment } from "../../state/orchestration.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { FieldRow } from "../settings/controls.tsx";

const file = "thread-vault.enc";
const storage = mobileVaultStorage(
  async () => (await t3Platform().readDocumentFile(file)) ?? null,
  (value) => t3Platform().writeDocumentFile(file, value),
);

export function ThreadVaultScreen() {
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation();
  const source = useRoute().params as DetailRoutes["ThreadVault"];
  const active = useSyncExternalStore(onAppStateChange, currentAppState) === "active";
  const focused = useIsFocused();
  const [vault] = useState(() =>
    createThreadVault(
      storage,
      mobileVaultCrypto((n) => new Uint8Array(t3Platform().randomBytes(n))),
      source ?? null,
      (input, { signal }) =>
        runAtomCommand(appAtomRegistry, orchestrationEnvironment.threadTranscript, input, {
          signal,
          reportFailure: false,
          reportDefect: false,
        }),
    ),
  );
  const view = useSyncExternalStore(vault.subscribe, vault.read);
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
            {selected && <Button label={m(labels.back)} onPress={() => vault.select(null)} />}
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
            <FieldRow
              placeholder={m(labels.search)}
              defaultValue=""
              verbatim
              onChange={vault.search}
            />
            {rows.length === 0 && (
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
            {view.confirming && (
              <>
                <Text color={theme.danger} numberOfLines={0}>
                  {m(labels.warning)}
                </Text>
                <Button label={m(labels.cancel)} onPress={vault.cancelRemoval} />
              </>
            )}
            {selected && (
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
  const { phase, saving } = vault.read();
  const creating = phase === "create";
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
        label={m(creating ? labels.create : saving ? labels.unlockSave : labels.unlock)}
        onPress={() => void vault.unlock(password, confirmation)}
      />
    </View>
  );
}
