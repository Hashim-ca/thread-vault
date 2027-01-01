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
  // The documents directory has one process, but two screens can race a save.
  const writing = new Set<string>();
  return (file: string): VaultStorage => ({
    read: () => read(file),
    async replace(expected, value) {
      if (writing.has(file)) throw new Error("Vault busy.");
      writing.add(file);
      try {
        if ((await read(file)) !== expected) throw new Error("Vault changed.");
        await write(file, value);
      } finally {
        writing.delete(file);
      }
    },
  });
}
