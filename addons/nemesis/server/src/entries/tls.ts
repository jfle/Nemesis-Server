import { X509Certificate, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { RemoteTlsInfo } from '../config.js';

export interface TlsMaterial {
  cert: string;
  key: string;
  info: RemoteTlsInfo;
}

/**
 * Describes a PEM certificate chain for players: fingerprints of the leaf
 * certificate and whether it is self-issued (then players pin it) or comes
 * from a CA such as Let's Encrypt (then normal validation applies).
 */
export function describeCertificate(certPem: string): RemoteTlsInfo {
  const leaf = new X509Certificate(certPem);
  const spki = leaf.publicKey.export({ type: 'spki', format: 'der' });
  const selfIssued = leaf.issuer === leaf.subject && leaf.checkIssued(leaf) && leaf.verify(leaf.publicKey);
  return {
    trust: selfIssued ? 'pinned' : 'public-ca',
    certSha256: createHash('sha256').update(leaf.raw).digest('hex'),
    spkiSha256: createHash('sha256').update(spki).digest('base64'),
    notAfter: new Date(leaf.validTo).toISOString(),
  };
}

/** Reads the certificate and key; throws with a message that names no secret. */
export function loadTlsMaterial(certFile: string, keyFile: string): TlsMaterial {
  const cert = readFileSync(certFile, 'utf8');
  const key = readFileSync(keyFile, 'utf8');
  return { cert, key, info: describeCertificate(cert) };
}
