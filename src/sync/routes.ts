import type { App } from '../http/context.js';
import { authOf, servicesOf } from '../http/context.js';
import { optionalQuery } from '../http/body.js';
import { requireAuth } from '../http/middleware.js';
import { badRequest } from '../util/errors.js';
import { isIsoTimestamp, nowIso } from '../util/time.js';

/**
 * One round-trip incremental sync for paired players. The first call (no `since`) returns the default
 * library and all history; later calls return only items/history changed after the previous `cursor`.
 * Continue watching is small and always returned whole so dismissals and progress stay current.
 */
export function registerSyncRoutes(app: App): void {
  app.get('/api/sync/library', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const profileId = authOf(c).profileId;
    const since = optionalQuery(c, 'since');
    if (since !== undefined && !isIsoTimestamp(since)) throw badRequest('since must be an ISO timestamp');
    const cursor = nowIso();
    const libraries = await services.library.listLibraries(profileId);
    const library = libraries.find((entry) => entry.isDefault) ?? libraries[0];
    const continueWatching = await services.history.continueWatching(profileId, 100);
    if (!library) {
      const history = since === undefined
        ? (await services.history.history(profileId, { limit: 100000, offset: 0 })).items
        : await services.history.historyChangedSince(profileId, since);
      return c.json({ libraryId: null, cursor, full: since === undefined, items: [], removed: [], history, continueWatching });
    }
    const items: unknown[] = [];
    const removed: Array<{ id: string; mediaType: string; tmdbId: string }> = [];
    if (since === undefined) {
      const page = await services.library.listItems(profileId, library.id, { limit: 100000, offset: 0 });
      items.push(...page.items);
    } else {
      for (const item of await services.library.changedItems(profileId, library.id, since)) {
        if (item.removedAt || item.state.hidden) {
          removed.push({ id: item.id, mediaType: item.mediaType, tmdbId: item.tmdbId });
        } else {
          items.push(item);
        }
      }
    }
    const history = since === undefined
      ? (await services.history.history(profileId, { limit: 100000, offset: 0 })).items
      : await services.history.historyChangedSince(profileId, since);
    return c.json({
      libraryId: library.id,
      cursor,
      full: since === undefined,
      items,
      removed,
      history,
      continueWatching,
    });
  });
}
