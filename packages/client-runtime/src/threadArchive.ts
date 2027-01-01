export interface ThreadArchive {
  readonly title: string;
  readonly entries: ReadonlyArray<{
    readonly kind: string;
    readonly text: string;
    readonly preview?: string;
  }>;
}

const encoder = new TextEncoder();
const version = encoder.encode("T3VAULT1");
const saltLength = 16;
const nonceLength = 12;
const headerLength = version.length + saltLength + nonceLength;
export const archiveByteLimit = 32 * 1024 * 1024;

async function deriveKey(passphrase: string, salt: Uint8Array<ArrayBuffer>) {
  const material = await crypto.subtle.importKey(
    "raw",
    encoder.encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: 600_000, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function sealArchive(archive: ThreadArchive, passphrase: string) {
  if (passphrase.length < 12) throw new Error("Use at least 12 characters.");
  const bytes = encoder.encode(JSON.stringify(archive));
  if (headerLength + bytes.length + 16 > archiveByteLimit)
    throw new Error("Archive exceeds 32 MiB.");
  const salt = crypto.getRandomValues(new Uint8Array(saltLength));
  const iv = crypto.getRandomValues(new Uint8Array(nonceLength));
  const key = await deriveKey(passphrase, salt);
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: version },
    key,
    bytes,
  );
  const result = new Uint8Array(headerLength + encrypted.byteLength);
  result.set(version);
  result.set(salt, version.length);
  result.set(iv, version.length + saltLength);
  result.set(new Uint8Array(encrypted), headerLength);
  return result;
}

export async function openArchive(
  bytes: Uint8Array<ArrayBuffer>,
  passphrase: string,
): Promise<ThreadArchive> {
  if (
    bytes.length < headerLength + 16 ||
    bytes.length > archiveByteLimit ||
    !version.every((byte, index) => bytes[index] === byte)
  ) {
    throw new Error("Invalid archive.");
  }
  const key = await deriveKey(
    passphrase,
    bytes.subarray(version.length, version.length + saltLength),
  );
  const iv = bytes.subarray(version.length + saltLength, headerLength);
  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv, additionalData: version },
    key,
    bytes.subarray(headerLength),
  );
  return parseArchive(new TextDecoder("utf-8", { fatal: true }).decode(decrypted));
}

export function parseArchive(json: string): ThreadArchive {
  const data: unknown = JSON.parse(json);
  if (
    !data ||
    typeof data !== "object" ||
    !("title" in data) ||
    typeof data.title !== "string" ||
    !("entries" in data) ||
    !Array.isArray(data.entries) ||
    !data.entries.length ||
    !data.entries.every(
      (entry: unknown) =>
        entry &&
        typeof entry === "object" &&
        "kind" in entry &&
        typeof entry.kind === "string" &&
        "text" in entry &&
        typeof entry.text === "string" &&
        (!("preview" in entry) || typeof entry.preview === "string"),
    )
  ) {
    throw new Error("Invalid archive contents.");
  }
  return { title: data.title, entries: data.entries };
}
