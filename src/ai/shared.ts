import type { AiService } from './service.js';

/** The server's translation service, shared with the browser player's subtitle translation (Node only). */
let current: AiService | null = null;
export function setTranslator(ai: AiService): void { current = ai; }
export function translator(): AiService | null { return current; }
