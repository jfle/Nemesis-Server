import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
// @ts-expect-error plain ES module of the Home Assistant add-on
import { discovery, register } from '../addons/nemesis/discovery.mjs';

const id = 'nemesis_0123456789abcdef';

test('player sensors are announced for a Nemesis player and nothing else', () => {
  const configs = discovery(id, 'Living Room TV') as [string, Record<string, unknown>][];
  const topics = configs.map(([topic]) => topic);
  assert.ok(topics.includes(`homeassistant/binary_sensor/${id}/server_active/config`));
  assert.ok(topics.includes(`homeassistant/sensor/${id}/server_session/config`));
  const active = configs.find(([t]) => t.endsWith('/server_active/config'))![1];
  assert.equal(active.state_topic, `nemesis/player/${id}/playback`);
  assert.equal(active.default_entity_id, 'binary_sensor.living_room_tv_nemesis_active');
  assert.deepEqual((active.device as { identifiers: string[] }).identifiers, [id]);
  assert.deepEqual(discovery('someone_else', 'x'), []);
});

test('the add-on registers a player when its discovery record appears, and clears it when removed', () => {
  const client = Object.assign(new EventEmitter(), {
    published: [] as [string, string][],
    subscribe() {},
    publish(topic: string, body: string) { this.published.push([topic, body]); },
  });
  register(client);
  client.emit('connect');
  const record = { state_topic: `nemesis/player/${id}/playback`, unique_id: `${id}_playback`, device: { identifiers: [id], name: 'Bedroom TV' } };
  client.emit('message', `homeassistant/sensor/${id}/playback/config`, Buffer.from(JSON.stringify(record)));
  const announced = client.published.length;
  assert.ok(announced > 10);
  // A forged record for another player's topic is ignored.
  client.emit('message', `homeassistant/sensor/${id}/playback/config`, Buffer.from(JSON.stringify({ ...record, state_topic: 'x' })));
  assert.equal(client.published.length, announced);
  client.emit('message', `homeassistant/sensor/${id}/playback/config`, Buffer.alloc(0));
  assert.ok(client.published.slice(announced).every(([, body]) => body === ''));
});
