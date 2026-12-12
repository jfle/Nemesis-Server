import type { App } from '../http/context.js';
import { authOf, servicesOf } from '../http/context.js';
import { requireAuth } from '../http/middleware.js';
import { nowIso } from '../util/time.js';

interface Page<T> {
  items: T[];
  hasMore: boolean;
}

async function collectPages<T>(fetchPage: (limit: number, offset: number) => Promise<Page<T>>): Promise<T[]> {
  const output: T[] = [];
  let offset = 0;
  for (;;) {
    const page = await fetchPage(200, offset);
    output.push(...page.items);
    if (!page.hasMore) return output;
    offset += page.items.length > 0 ? page.items.length : 200;
  }
}

/**
 * Full JSON export of the signed-in account's accessible profiles and the
 * active profile's data (libraries, history targets, ratings, favorites,
 * lists, settings, import jobs). Sessions, tokens and other members'
 * identifiers are never included.
 */
export function registerExportRoutes(app: App): void {
  app.get('/api/export', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const auth = authOf(c);
    const profileId = auth.profileId;

    const profiles = await services.auth.listProfiles(auth.googleSub);
    const libraries = [];
    for (const library of await services.library.listLibraries(profileId)) {
      const items = await collectPages((limit, offset) =>
        services.library.listItems(profileId, library.id, { limit, offset, includeHidden: true, includeRemoved: true }),
      );
      libraries.push({ ...library, items });
    }

    const historyTargets = await collectPages((limit, offset) =>
      services.history.history(profileId, { limit, offset }),
    );
    const ratings = await collectPages((limit, offset) => services.ratings.listRatings(profileId, { limit, offset }));
    const favorites = await collectPages((limit, offset) => services.ratings.listFavorites(profileId, { limit, offset }));

    const lists = [];
    for (const summary of await services.lists.listLists(profileId)) {
      lists.push(await services.lists.getList(profileId, summary.id));
    }

    return c.json({
      exportedAt: nowIso(),
      profileId,
      profiles: profiles.map((profile) => ({
        id: profile.id,
        name: profile.name,
        avatar: profile.avatar,
        isDefault: profile.isDefault,
        createdAt: profile.createdAt,
        updatedAt: profile.updatedAt,
      })),
      libraries,
      history: {
        targets: historyTargets,
        continueWatching: await services.history.continueWatching(profileId, 100, 3650),
      },
      ratings,
      favorites,
      lists,
      settings: await services.settings.get(profileId),
      importJobs: await services.importer.listJobs(profileId, 100),
    });
  });
}
