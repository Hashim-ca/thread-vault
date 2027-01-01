import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "~/rpc/atomRegistry";

export const threadVaultOpenAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("thread-vault:open"),
);

export function openThreadVault() {
  appAtomRegistry.set(threadVaultOpenAtom, true);
}

export function closeThreadVault() {
  appAtomRegistry.set(threadVaultOpenAtom, false);
}
