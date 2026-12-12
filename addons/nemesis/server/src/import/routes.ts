import type { App } from '../http/context.js';
import { authOf, servicesOf } from '../http/context.js';
import { booleanQuery, optionalQuery, readJsonBody } from '../http/body.js';
import { requireAuth } from '../http/middleware.js';
import { badRequest } from '../util/errors.js';
import { isObject, queryInt } from '../util/validate.js';

export function registerImportRoutes(app: App): void {
  app.post('/api/import/stremio', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const body = await readJsonBody(c, services.config.maxBodyBytes);

    // Accept either the raw datastore export or `{ payload: <export> }`.
    const payload = isObject(body.payload) ? body.payload : body;
    if (!isObject(payload)) throw badRequest('Import payload must be a JSON object');

    const result = await services.importer.importDatastore(authOf(c).profileId, payload, {
      libraryId: optionalQuery(c, 'libraryId'),
      dryRun: booleanQuery(c, 'dryRun') ?? false,
    });
    return c.json({ import: result }, result.dryRun ? 200 : 201);
  });

  app.get('/api/import/jobs', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const jobs = await services.importer.listJobs(
      authOf(c).profileId,
      queryInt(optionalQuery(c, 'limit'), 20, { min: 1, max: 100 }),
    );
    return c.json({ jobs });
  });
}
