import type { App } from '../http/context.js';
import { authOf, servicesOf } from '../http/context.js';
import { readJsonBody } from '../http/body.js';
import { requireAuth } from '../http/middleware.js';
import { optionalString, requiredString } from '../util/validate.js';

export function registerProfileRoutes(app: App): void {
  app.get('/api/profiles', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const profiles = await services.auth.listProfiles(authOf(c).googleSub);
    return c.json({ profiles });
  });

  app.post('/api/profiles', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const auth = authOf(c);
    const body = await readJsonBody(c, services.config.maxBodyBytes);
    const name = requiredString(body, 'name', { maxLength: 80 });
    const avatar = optionalString(body, 'avatar', { maxLength: 2048 });

    const created = await services.auth.createProfile({
      name,
      googleSub: auth.googleSub,
      email: auth.email,
      avatar: avatar ?? null,
    });
    // createProfile works with the storage row; read it back so the response
    // matches the camelCase Profile shape used by every other endpoint.
    const profile = await services.auth.getProfile(created.id);
    return c.json({ profile }, 201);
  });

  app.patch('/api/profiles/:profileId', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const auth = authOf(c);
    const profileId = c.req.param('profileId');
    await services.auth.assertOwner(profileId, auth.googleSub);

    const body = await readJsonBody(c, services.config.maxBodyBytes);
    const name = optionalString(body, 'name', { maxLength: 80 });
    const avatar = typeof body.avatar === 'string' ? body.avatar.slice(0, 2048) : body.avatar === null ? null : undefined;

    const profile = await services.auth.updateProfile(profileId, { name, avatar });
    return c.json({ profile });
  });

  app.delete('/api/profiles/:profileId', requireAuth(), async (c) => {
    const services = servicesOf(c);
    await services.auth.deleteProfile(authOf(c), c.req.param('profileId'));
    return c.body(null, 204);
  });

  app.get('/api/profiles/:profileId/members', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const auth = authOf(c);
    const profileId = c.req.param('profileId');
    await services.auth.assertOwner(profileId, auth.googleSub);
    return c.json({ members: await services.auth.listMembers(profileId) });
  });

  app.delete('/api/profiles/:profileId/members/:googleSub', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const auth = authOf(c);
    const profileId = c.req.param('profileId');
    await services.auth.assertOwner(profileId, auth.googleSub);
    await services.auth.removeMember(profileId, c.req.param('googleSub'));
    return c.body(null, 204);
  });

  app.post('/api/profiles/:profileId/invites', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const auth = authOf(c);
    const profileId = c.req.param('profileId');
    await services.auth.assertOwner(profileId, auth.googleSub);

    const body = await readJsonBody(c, services.config.maxBodyBytes);
    const role = body.role === 'owner' ? 'owner' : 'member';
    const expiresInDays = typeof body.expiresInDays === 'number' ? Math.min(365, Math.max(1, Math.trunc(body.expiresInDays))) : 14;
    const maxUses = typeof body.maxUses === 'number' ? Math.min(100, Math.max(1, Math.trunc(body.maxUses))) : 1;

    const invite = await services.auth.createInvite(profileId, auth.googleSub, { role, expiresInDays, maxUses });
    return c.json(invite, 201);
  });

  app.post('/api/profiles/join', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const auth = authOf(c);
    const body = await readJsonBody(c, services.config.maxBodyBytes);
    const code = requiredString(body, 'code', { maxLength: 128 });
    const profile = await services.auth.acceptInvite(code, auth.googleSub, auth.email);
    return c.json({ profile }, 201);
  });
}
