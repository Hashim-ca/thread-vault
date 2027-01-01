import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "~/rpc/atomRegistry";

export const threadVaultRequestAtom = Atom.make<{
  source: ScopedThreadRef | "private" | null;
} | null>(null).pipe(Atom.keepAlive, Atom.withLabel("thread-vault:request"));

export function openThreadVault(source: ScopedThreadRef | "private" | null) {
  appAtomRegistry.set(threadVaultRequestAtom, { source });
}

export function closeThreadVault() {
  appAtomRegistry.set(threadVaultRequestAtom, null);
}
