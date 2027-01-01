import { gcm } from "@noble/ciphers/aes.js";
import { pbkdf2Async } from "@noble/hashes/pbkdf2.js";
import { sha256 } from "@noble/hashes/sha2.js";
import type { VaultCrypto, VaultStorage } from "./threadVault.ts";

// Hermes has no SubtleCrypto. Use the same authenticated format and platform entropy.
export function mobileVaultCrypto(random: VaultCrypto["random"]): VaultCrypto {
  return {
    random,
    async derive(passphrase, salt) {
      const key = await pbkdf2Async(sha256, passphrase, salt, { c: 600_000, dkLen: 32 });
      const header = new TextEncoder().encode("T3VAULT1");
      return {
        encrypt: async (iv, bytes) => gcm(key, iv, header).encrypt(bytes),
        decrypt: async (iv, bytes) => gcm(key, iv, header).decrypt(bytes),
      };
    },
  };
}

export function mobileVaultFiles(
  read: (file: string) => Promise<string | null>,
  write: (file: string, value: string) => Promise<void>,
) {
  const stores = new Map<string, VaultStorage>();
  return (file: string) => {
    const current = stores.get(file);
    if (current) return current;
    const storage = mobileVaultStorage(
      () => read(file),
      (value) => write(file, value),
    );
    stores.set(file, storage);
    return storage;
  };
}

// The app's documents directory has one process, but two screens can race a save.
export function mobileVaultStorage(
  read: VaultStorage["read"],
  write: (value: string) => Promise<void>,
): VaultStorage {
  let writing = false;
  return {
    read,
    async replace(expected, value) {
      if (writing) throw new Error("Vault busy.");
      writing = true;
      try {
        if ((await read()) !== expected) throw new Error("Vault changed.");
        await write(value);
      } finally {
        writing = false;
      }
    },
  };
}
