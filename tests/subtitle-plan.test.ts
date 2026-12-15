import { test } from 'node:test';
import assert from 'node:assert/strict';
import { captions, exactFor } from '../src/entries/tracks.js';

const srt = (n: number) => Array.from({ length: n }, (_, i) =>
  `${i + 1}\n00:00:${String(10 + i).padStart(2, '0')},000 --> 00:00:${String(10 + i).padStart(2, '0')},800\nline ${i}\n`).join('\n');

function setup(t: any, subtitles: Array<{ url: string, lang: string, file?: string }>) {
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    subtitles: subtitles.map(s => ({ url: s.url, lang: s.lang, subtitleFileName: s.file ?? 'Other.Release.720p.x264-ABC' })),
  }));
  return async (url: string) => {
    if (url.startsWith('https://stream')) throw Error('no hash');
    return { bytes: Buffer.from(srt(40)), size: 0 };
  };
}
const media = (tracks: any[] = []) => ({ type: 'series', id: 'tt1:1:1', url: 'https://stream/x', filename: 'Show.S01E01.1080p.WEB-DL.DDP5.1.H.264-GRP.mkv', local: '', tracks, nativeIndex: tracks[0]?.index });
const english = [{ index: 3, codec_type: 'subtitle', codec_name: 'subrip', tags: { language: 'eng' } }];
const greek = [{ index: 2, codec_type: 'subtitle', codec_name: 'subrip', tags: { language: 'gre' } }];

test('release words decide whether an online subtitle is made for this file', () => {
  const file = 'Show.S01E01.1080p.WEB-DL.DDP5.1.H.264-GRP.mkv';
  assert.equal(exactFor(file, { hash: true, label: '' }), true);
  assert.equal(exactFor(file, { hash: false, label: 'Show.S01E01.1080p.WEB-DL.DDP5.1.H.264-GRP' }), true);
  assert.equal(exactFor(file, { hash: false, label: 'Show S01E01 720p HDTV x264-OTHER' }), false);
});

test('Greek built into the video comes first', async t => {
  const download = setup(t, [{ url: 'https://os/ell-exact', lang: 'ell', file: 'Show.S01E01.1080p.WEB-DL.DDP5.1.H.264-GRP' }]);
  const plan = await captions(media(greek) as any, download as any, true);
  assert.equal(plan.step, 'embedded');
});

test('Greek made for this file beats translating the built-in English', async t => {
  const download = setup(t, [{ url: 'https://os/ell-exact', lang: 'ell', file: 'Show.S01E01.1080p.WEB-DL.DDP5.1.H.264-GRP' }]);
  const plan = await captions(media(english) as any, download as any, true);
  assert.equal(plan.step, 'exact');
  assert.equal(plan.exact, true);
});

test('the built-in English is translated before other online Greek', async t => {
  const download = setup(t, [{ url: 'https://os/ell-other', lang: 'ell' }]);
  const plan = await captions(media(english) as any, download as any, true);
  assert.equal(plan.step, 'translate-embedded');
  assert.equal(plan.from, 'eng');
});

test('without built-in subtitles: other online Greek, then a translation, then English', async t => {
  let download = setup(t, [{ url: 'https://os/ell-other', lang: 'ell' }, { url: 'https://os/eng', lang: 'eng' }]);
  assert.equal((await captions(media() as any, download as any, true)).step, 'online');
  t.mock.restoreAll();
  download = setup(t, [{ url: 'https://os/fra', lang: 'fre' }, { url: 'https://os/eng', lang: 'eng' }]);
  const translated = await captions(media() as any, download as any, true);
  assert.equal(translated.step, 'translate-online');
  assert.equal(translated.from, 'eng');
  assert.equal(translated.source?.length, 40);
  const untranslated = await captions(media() as any, download as any, false);
  assert.equal(untranslated.step, 'fallback');
  assert.equal(untranslated.lang, 'eng');
});
