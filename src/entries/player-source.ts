import { createHash } from 'node:crypto';
import type { App } from '../http/context.js';
import { requireAuth } from '../http/middleware.js';
import { readJsonBody } from '../http/body.js';
import { streamSource } from './streams.js';

// Clients get a cache identifier and resource results, never the configured install URL.
export function registerPlayerSource(app: App) {
  app.get('/api/player/source', requireAuth(), c => {
    const [url] = streamSource();
    c.header('Cache-Control', 'private, no-store');
    return c.json({ source: url ? createHash('sha256').update(url).digest('hex') : null });
  });

  app.post('/api/player/source', requireAuth(), async c => {
    const [url] = streamSource();
    if (!url) return c.json({ error: { message: 'No shared source configured.' } }, 404);
    const { resource } = await readJsonBody(c, 8192);
    // Only protocol resources below the operator's configured base. No arbitrary URLs or redirects.
    if (typeof resource !== 'string' || !/^(?:manifest|stream\/(?:movie|series)\/[\w:.-]+|subtitles\/(?:movie|series)\/[\w:.-]+(?:\/[\w%+&=.,~-]+)?)\.json$/.test(resource)
        || resource.includes('/../') || resource.includes('/./') || /%(?:2f|5c|00|0d|0a)/i.test(resource)) {
      return c.json({ error: { message: 'Invalid source resource.' } }, 400);
    }
    c.header('Cache-Control', 'private, no-store');
    try {
      const upstream = await fetch(url.slice(0, -'manifest.json'.length) + resource, {
        headers: { 'User-Agent': 'AIOStreams-compatible NemesisServer', Accept: 'application/json' },
        redirect: 'error', signal: AbortSignal.timeout(42000)
      });
      if (upstream.ok) {
        const data = await upstream.json() as Record<string, unknown>;
        if (resource === 'manifest.json') {
          return c.json({ id: 'nemesis.shared', name: 'AIOStreams', types: data.types, resources: data.resources, idPrefixes: data.idPrefixes });
        }
        const key = resource.startsWith('stream/') ? 'streams' : 'subtitles';
        if (Array.isArray(data[key])) return c.json({ [key]: data[key] });
      }
    } catch { /* Upstream diagnostics may contain credentials. */ }
    return c.json({ error: { message: 'Shared source unavailable.' } }, 502);
  });
}
