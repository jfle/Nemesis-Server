import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { clear, transcode, type Entry } from '../src/entries/streams.js';

// Uses shell scripts in place of FFmpeg, and /dev/null in place of the decoder.
const skip = process.platform === 'win32';
let root = '';
const saved = { ...process.env };

function script(name: string, body: string) {
  const path = join(root, name);
  writeFileSync(path, `#!/bin/sh\necho ${name} >> ${root}/runs\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}
const runs = () => existsSync(join(root, 'runs')) ? readFileSync(join(root, 'runs'), 'utf8').trim().split('\n') : [];
async function until(check: () => boolean) {
  for (let i = 0; i < 100 && !check(); i++) await sleep(20);
  assert.ok(check());
}
function entry(): Entry {
  const folder = join(root, 'out');
  mkdirSync(folder);
  return { url: '', filename: '', id: 'tt1', type: 'movie', expires: 0, local: 'http://127.0.0.1:9/x', profile: 'p',
    folder, first: 0, latest: 0, tracks: [{ codec_type: 'video', codec_name: 'hevc', pix_fmt: 'yuv420p10le', width: 3840, height: 2160 }] };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hw-'));
  mkdirSync(join(root, 'v4l', 'null'), { recursive: true });
  writeFileSync(join(root, 'v4l', 'null', 'name'), 'rpi-hevc-dec\n');
  process.env.V4L_NAMES = join(root, 'v4l');
  process.env.FFMPEG = script('software', 'exec sleep 30');
});
afterEach(() => { process.env = { ...saved }; rmSync(root, { recursive: true, force: true }); });

test('a failing hardware decoder is replaced by software at the same position', { skip }, async () => {
  process.env.FFMPEG_RPI = script('hardware', 'exit 1');
  const e = entry();
  transcode(e, 0, e.folder!);
  await until(() => runs().includes('software'));
  assert.deepEqual(runs(), ['hardware', 'software']);
  assert.equal(e.software, true);
  assert.equal(e.hardware, false);
  clear(e);
});

test('stopping a hardware conversion does not start a software one', { skip }, async () => {
  process.env.FFMPEG_RPI = script('hardware', 'exec sleep 30');
  const e = entry();
  transcode(e, 0, e.folder!);
  const child = e.child!;
  await until(() => runs().length === 1);
  clear(e);
  await until(() => child.signalCode === 'SIGKILL');
  await sleep(200);
  assert.deepEqual(runs(), ['hardware']);
  assert.equal(e.child, undefined);
  assert.ok(!e.software);
});
