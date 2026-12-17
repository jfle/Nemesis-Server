/** WebVTT rendering and subtitle language helpers for Google Cast text tracks. */
export interface Cue {
  start: number;
  end: number;
  text: string;
}

export const MAX_CAST_CUES = 20000;

/** Validates cue-shaped input from trusted API callers, dropping unusable entries. */
export function normalizeCues(input: unknown): Cue[] {
  if (!Array.isArray(input)) return [];
  const cues: Cue[] = [];
  for (const raw of input.slice(0, MAX_CAST_CUES + 1)) {
    if (typeof raw !== 'object' || raw === null) continue;
    const item = raw as Record<string, unknown>;
    const start = Number(item.start);
    const end = Number(item.end);
    const text = typeof item.text === 'string' ? item.text : typeof item.line === 'string' ? item.line : '';
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= 0 || end <= start || !text.trim()) continue;
    const safeStart = Math.max(0, start);
    const safeEnd = Math.max(safeStart + 0.001, end);
    cues.push({ start: safeStart, end: safeEnd, text });
    if (cues.length >= MAX_CAST_CUES) break;
  }
  cues.sort((a, b) => a.start - b.start);
  return cues;
}

function timestamp(seconds: number): string {
  const totalMs = Math.max(0, Math.round(seconds * 1000));
  const ms = totalMs % 1000;
  const totalSeconds = Math.floor(totalMs / 1000);
  const s = totalSeconds % 60;
  const m = Math.floor(totalSeconds / 60) % 60;
  const h = Math.floor(totalSeconds / 3600);
  const pad = (value: number, size = 2) => String(value).padStart(size, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(ms, 3)}`;
}

function escapeText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\u0000/g, '');
}

/** Converts cues to a static WebVTT document suitable for a Cast text track. */
export function toWebVtt(cues: Cue[]): string {
  let out = 'WEBVTT\n\n';
  for (const cue of cues) {
    if (!Number.isFinite(cue.start) || !Number.isFinite(cue.end) || cue.end <= cue.start) continue;
    const text = escapeText(cue.text).trim();
    if (!text) continue;
    out += `${timestamp(cue.start)} --> ${timestamp(cue.end)}\n${text}\n\n`;
  }
  return out;
}

const BCP47: Record<string, string> = {
  ell: 'el', gre: 'el', el: 'el',
  eng: 'en', en: 'en',
  deu: 'de', ger: 'de', de: 'de',
  fra: 'fr', fre: 'fr', fr: 'fr',
  spa: 'es', es: 'es',
  ita: 'it', it: 'it',
  por: 'pt', pt: 'pt',
  nld: 'nl', dut: 'nl', nl: 'nl',
  rus: 'ru', ru: 'ru',
  tur: 'tr', tr: 'tr',
  und: 'und',
};

const NAMES: Record<string, string> = {
  ell: 'Greek', gre: 'Greek', el: 'Greek',
  eng: 'English', en: 'English',
  deu: 'German', ger: 'German', de: 'German',
  fra: 'French', fre: 'French', fr: 'French',
  spa: 'Spanish', es: 'Spanish',
  ita: 'Italian', it: 'Italian',
  por: 'Portuguese', pt: 'Portuguese',
  nld: 'Dutch', dut: 'Dutch', nl: 'Dutch',
  rus: 'Russian', ru: 'Russian',
  tur: 'Turkish', tr: 'Turkish',
};

/** BCP-47 language code for a Cast MediaTrack (Cast uses e.g. "el", "en"). */
export function castLanguage(lang: string | undefined): string {
  const key = (lang || '').trim().toLowerCase();
  if (BCP47[key]) return BCP47[key]!;
  if (/^[a-z]{2,3}(?:-[a-z0-9]+)?$/i.test(key)) return key;
  return 'und';
}

/** Human readable track name shown on the Cast device. */
export function castLanguageName(lang: string | undefined): string {
  const key = (lang || '').trim().toLowerCase();
  return NAMES[key] || (key ? key.toUpperCase() : 'Subtitles');
}
