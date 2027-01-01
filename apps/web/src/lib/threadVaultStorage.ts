import type { VaultStorage } from "@t3tools/client-runtime/thread-vault";

// Compare and replace in one transaction so another tab cannot silently lose a copy.
function accessVault(write?: { expected: string | null; value: string }): Promise<string | null> {
  return new Promise((resolve, reject) => {
    if (!globalThis.crypto?.subtle) throw new Error("Secure context required.");
    const request = indexedDB.open("t3-thread-vault", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("vault");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("vault")) {
        db.close();
        reject(new Error("Invalid vault store."));
        return;
      }
      const transaction = db.transaction("vault", write ? "readwrite" : "readonly");
      db.close();
      const store = transaction.objectStore("vault");
      const read = store.get("copies");
      let stored: string | null = null;
      read.onsuccess = () => {
        const value: unknown = read.result;
        if (value !== undefined && typeof value !== "string") {
          transaction.abort();
          return;
        }
        stored = value ?? null;
        if (write) {
          if (stored !== write.expected) transaction.abort();
          else store.put(write.value, "copies");
        }
      };
      transaction.onabort = () => reject(transaction.error ?? new Error("Vault changed."));
      transaction.oncomplete = () => resolve(stored);
    };
  });
}

export const threadVaultStorage: VaultStorage = {
  read: () => accessVault(),
  async replace(expected, value) {
    await accessVault({ expected, value });
  },
};
