/**
 * Authenticated encryption for secrets stored in the database (AES-256-GCM
 * through WebCrypto, so the same code runs on Node and in a Worker).
 *
 * Sealed values look like `enc:v1:<iv>:<ciphertext>` (base64url). Anything
 * without that prefix is treated as legacy plaintext, so databases written
 * before encryption was switched on keep working and are sealed on next write.
 *
 * The key is independent of TOKEN_SECRET: rotating the token secret signs
 * everyone out but never makes stored secrets unreadable.
 */

const PREFIX = 'enc:v1:';
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Decodes a DATA_ENCRYPTION_KEY value; throws unless it is exactly 32 bytes. */
export function parseEncryptionKey(raw: string): Uint8Array<ArrayBuffer> {
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = fromBase64Url(raw.trim());
  } catch {
    throw new Error('DATA_ENCRYPTION_KEY must be 32 random bytes encoded as base64url');
  }
  if (bytes.length !== 32) throw new Error('DATA_ENCRYPTION_KEY must be 32 random bytes encoded as base64url');
  return bytes;
}

export function isSealed(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(PREFIX);
}

export class SecretBox {
  private constructor(private readonly key: CryptoKey) {}

  static async create(rawKey: string): Promise<SecretBox> {
    const key = await crypto.subtle.importKey('raw', parseEncryptionKey(rawKey), 'AES-GCM', false, ['encrypt', 'decrypt']);
    return new SecretBox(key);
  }

  /** `context` is authenticated but not stored: a sealed value only opens in the place it was sealed for. */
  async seal(plain: string, context: string): Promise<string> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: encoder.encode(context) },
      this.key,
      encoder.encode(plain),
    );
    return `${PREFIX}${toBase64Url(iv)}:${toBase64Url(new Uint8Array(cipher))}`;
  }

  async open(sealed: string, context: string): Promise<string> {
    const [iv, cipher] = sealed.slice(PREFIX.length).split(':');
    if (!iv || !cipher) throw new Error('Malformed sealed value');
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64Url(iv), additionalData: encoder.encode(context) },
      this.key,
      fromBase64Url(cipher),
    );
    return decoder.decode(plain);
  }
}
