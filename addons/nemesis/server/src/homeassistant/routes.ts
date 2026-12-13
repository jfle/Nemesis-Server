import type { App } from '../http/context.js';
import { requireAuth } from '../http/middleware.js';
import { notFound } from '../util/errors.js';

/**
 * Home Assistant add-on only: the MQTT login for paired players on the home
 * network, so a player reports to Home Assistant (and appears there under
 * Discovered) without anyone typing broker details. The add-on wrapper fills
 * NEMESIS_MQTT_* from Supervisor's MQTT service. Registered on the home
 * network listener only, never on the remote-access one, and only for a
 * player's own bearer token (a Home Assistant panel session does not count).
 */
export function registerHomeAssistantRoutes(app: App): void {
  app.get('/api/home-assistant/mqtt', requireAuth(), (c) => {
    const broker = process.env.NEMESIS_MQTT_BROKER?.trim();
    if (!broker) throw notFound('This server has no MQTT broker to share');
    c.header('Cache-Control', 'no-store');
    return c.json({
      broker,
      username: process.env.NEMESIS_MQTT_USERNAME || null,
      password: process.env.NEMESIS_MQTT_PASSWORD || null,
    });
  });
}
