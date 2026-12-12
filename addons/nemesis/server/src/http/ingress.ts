import type { TrustedIngressUser } from './context.js';

/**
 * Supervisor ingress proxy address on the hassio network. Per the ingress
 * guide, apps that accept forwarded identity headers must only accept
 * connections from this address — Supervisor strips any incoming
 * `X-Remote-User-*` headers and sets its own, so they are trustworthy
 * only when the TCP peer really is the Supervisor proxy.
 */
export const SUPERVISOR_INGRESS_IP = '172.30.32.2';

export type HeaderGetter = (name: string) => string | undefined;

/**
 * Extracts the Home Assistant user Supervisor attached to an ingress
 * session, or null when the request did not arrive via trusted ingress.
 * Returns null (treat as unknown, never as a default user) when the
 * source is not the Supervisor proxy or no user id is present.
 */
export function userFromIngressHeaders(
  getHeader: HeaderGetter,
  remoteAddress: string | null | undefined,
): TrustedIngressUser | null {
  if (!remoteAddress) return null;
  const normalized = remoteAddress.startsWith('::ffff:') ? remoteAddress.slice('::ffff:'.length) : remoteAddress;
  if (normalized !== SUPERVISOR_INGRESS_IP) return null;

  const id = getHeader('x-remote-user-id')?.trim();
  if (!id) return null;
  return {
    id,
    username: getHeader('x-remote-user-name')?.trim() || null,
    displayName: getHeader('x-remote-user-display-name')?.trim() || null,
  };
}
