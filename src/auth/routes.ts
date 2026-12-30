import type { App } from '../http/context.js';
import { authOf, ingressUserOf, servicesOf } from '../http/context.js';
import { readJsonBody } from '../http/body.js';
import { requireAuth } from '../http/middleware.js';
import { forbidden } from '../util/errors.js';
import { remoteAccessInfo } from '../config.js';
import { optionalString, requiredString } from '../util/validate.js';

export function registerAuthRoutes(app: App): void {
  app.post('/api/auth/refresh', async (c) => {
    const services = servicesOf(c);
    const body = await readJsonBody(c, services.config.maxBodyBytes);
    const result = await services.auth.refresh(requiredString(body, 'refreshToken', { maxLength: 512 }));
    // Players already paired learn the remote address on their next refresh.
    return c.json({ ...result, remote: remoteAccessInfo(services.config) });
  });

  /**
   * Ingress bootstrap: exchanges the HA user Supervisor attached to this
   * ingress session for AtlasMedia session tokens. Only reachable when the
   * runtime resolver identified a trusted ingress user (Node entry on HA:
   * source is the Supervisor proxy at 172.30.32.2). Browser-only guards:
   * a custom header a cross-site form cannot set without preflight, and
   * Sec-Fetch-Site must be same-origin when the browser sends it.
   */
  app.post('/api/auth/ingress', async (c) => {
    const ingressUser = ingressUserOf(c);
    if (!ingressUser) throw forbidden('Ingress sign-in is only available through Home Assistant ingress');
    if (c.req.header('x-nemesis-ingress') !== '1') throw forbidden('Missing ingress sign-in header');
    const secFetchSite = c.req.header('sec-fetch-site');
    if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
      throw forbidden('Cross-site ingress sign-in is not allowed');
    }
    const services = servicesOf(c);
    return c.json(
      await services.auth.loginWithHomeAssistant({
        haUserId: ingressUser.id,
        username: ingressUser.username,
        displayName: ingressUser.displayName,
      }),
    );
  });

  app.post('/api/auth/logout', requireAuth(), async (c) => {
    const services = servicesOf(c);
    await services.auth.logout(authOf(c));
    return c.body(null, 204);
  });

  app.delete('/api/auth/account', requireAuth(), async (c) => {
    const services = servicesOf(c);
    await services.auth.deleteAccount(authOf(c));
    return c.body(null, 204);
  });

  app.get('/api/auth/me', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const auth = authOf(c);
    const [profile, sessions] = await Promise.all([
      services.auth.getProfile(auth.profileId),
      services.auth.listSessions(auth.profileId, auth.sessionId),
    ]);
    const current = sessions.find((session) => session.id === auth.sessionId) ?? null;
    return c.json({
      profile,
      email: auth.email,
      role: auth.role,
      session: current,
      expiresAt: auth.expiresAt,
    });
  });

  app.get('/api/auth/sessions', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const auth = authOf(c);
    return c.json({ sessions: await services.auth.listSessions(auth.profileId, auth.sessionId) });
  });

  app.delete('/api/auth/sessions/:sessionId', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const auth = authOf(c);
    await services.auth.revokeSessionForProfile(auth.profileId, c.req.param('sessionId'));
    return c.body(null, 204);
  });

  // ------------------------------------------------------------- device flow

  app.post('/api/auth/device/start', async (c) => {
    const services = servicesOf(c);
    const body = await readJsonBody(c, services.config.maxBodyBytes);
    const start = await services.auth.startDeviceCode({
      deviceName: optionalString(body, 'deviceName', { maxLength: 120 }),
      platform: optionalString(body, 'platform', { maxLength: 40 }),
    });
    return c.json(start, 201);
  });

  app.get('/api/auth/device/pending', requireAuth(), async (c) => {
    const services = servicesOf(c);
    return c.json({ devices: await services.auth.listPendingDeviceCodes(authOf(c)) });
  });

  app.post('/api/auth/device/approve', requireAuth(), async (c) => {
    const services = servicesOf(c);
    const body = await readJsonBody(c, services.config.maxBodyBytes);
    const approved = await services.auth.approveDeviceCode(
      authOf(c),
      requiredString(body, 'userCode', { maxLength: 16 }),
      { ownProfile: body.ownProfile === true },
    );
    return c.json(approved);
  });

  app.post('/api/auth/device/token', async (c) => {
    const services = servicesOf(c);
    const body = await readJsonBody(c, services.config.maxBodyBytes);
    const deviceCode = requiredString(body, 'deviceCode', { maxLength: 128 });
    const result = await services.auth.pollDeviceCode(deviceCode);
    if (!result) {
      return c.json(
        {
          status: 'pending',
          interval: services.config.devicePollIntervalSeconds,
          message: 'Waiting for approval',
        },
        202,
      );
    }
    return c.json({ ...result, remote: remoteAccessInfo(services.config) });
  });
}
