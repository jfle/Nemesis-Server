import type { MediaType } from '../types.js';

/** One genre list for movies and series. Where TMDB has no series genre, `words` are matched as keywords. */
export interface ExploreGenre { movie?: number; series?: number; words?: string[]; names: string[] }
export const GENRES: Record<string, ExploreGenre> = {
  action: { movie: 28, series: 10759, names: ['action', 'δράση', 'περιπέτεια δράσης'] },
  adventure: { movie: 12, series: 10759, names: ['adventure', 'περιπέτεια'] },
  animation: { movie: 16, series: 16, names: ['animation', 'cartoon', 'κινούμενα σχέδια'] },
  comedy: { movie: 35, series: 35, names: ['comedy', 'κωμωδία'] },
  crime: { movie: 80, series: 80, names: ['crime', 'έγκλημα', 'αστυνομικό', 'αστυνομικά'] },
  documentary: { movie: 99, series: 99, names: ['documentary', 'ντοκιμαντέρ'] },
  drama: { movie: 18, series: 18, names: ['drama', 'δράμα'] },
  family: { movie: 10751, series: 10751, names: ['family', 'οικογενειακό', 'οικογενειακές'] },
  fantasy: { movie: 14, series: 10765, names: ['fantasy', 'φαντασίας'] },
  history: { movie: 36, words: ['history', 'historical drama', 'period drama'], names: ['history', 'ιστορικό', 'ιστορικές'] },
  horror: { movie: 27, words: ['horror', 'supernatural horror', 'psychological horror'], names: ['horror', 'τρόμος', 'τρόμου'] },
  mystery: { movie: 9648, series: 9648, names: ['mystery', 'μυστήριο', 'μυστηρίου'] },
  reality: { words: ['reality show'], series: 10764, names: ['reality', 'ριάλιτι'] },
  romance: { movie: 10749, words: ['romance', 'love'], names: ['romance', 'ρομαντικό', 'ρομαντική'] },
  scifi: { movie: 878, series: 10765, names: ['sci-fi', 'science fiction', 'επιστημονική φαντασία', 'επιστημονικής φαντασίας'] },
  thriller: { movie: 53, words: ['thriller', 'psychological thriller', 'suspense'], names: ['thriller', 'θρίλερ'] },
  war: { movie: 10752, series: 10768, names: ['war', 'πόλεμος', 'πολεμικό', 'πολεμικές'] },
  western: { movie: 37, series: 37, names: ['western', 'γουέστερν'] },
};

/** Keyword categories. `parent` nests a category under another one; home renovation stays apart from car restoration. */
export interface ExploreTheme { label: string; el: string; parent?: string; words: string[]; not?: string[]; factual?: boolean; names: string[] }
export const THEMES: Record<string, ExploreTheme> = {
  speed: { label: 'Speed', el: 'Speed', words: ['automobile', 'sports car', 'motorsport', 'car race', 'racing', 'street race', 'hot rod', 'custom car', 'street racing', 'auto racing', 'motorcycle racing'], names: ['speed', 'ταχύτητα'] },
  cars: { label: 'Cars', el: 'Αυτοκίνητα', parent: 'speed', words: ['automobile', 'car race', 'hot rod', 'custom car', 'sports car'], names: ['cars', 'car', 'αυτοκίνητα', 'αυτοκίνητο'] },
  motorcycles: { label: 'Motorcycles', el: 'Μηχανές', parent: 'speed', words: ['motorcycle gang', 'motorcycle documentary', 'motorcycle chase', 'motorcycle racing', 'biker'], names: ['motorcycles', 'motorcycle', 'μηχανές', 'μοτοσικλέτες'] },
  racing: { label: 'Racing', el: 'Αγώνες', parent: 'speed', words: ['motorsport', 'car race', 'racing', 'street race', 'formula 1', 'race car driver'], names: ['racing', 'αγώνες ταχύτητας', 'αγώνες'] },
  carbuilds: { label: 'Car restoration', el: 'Ανακατασκευές αυτοκινήτων', parent: 'speed', words: ['car restoration', 'custom car', 'hot rod', 'auto repair', 'auto mechanic', 'mechanic'], not: ['home renovation', 'interior design'], factual: true, names: ['car restoration', 'ανακατασκευές', 'ανακατασκευή αυτοκινήτων'] },
  renovation: { label: 'Home renovation', el: 'Ανακαίνιση σπιτιών', words: ['home renovation', 'house renovation', 'home improvement', 'interior design', 'renovation'], not: ['car restoration', 'hot rod', 'custom car'], factual: true, names: ['renovation', 'home renovation', 'ανακαίνιση', 'ανακαινίσεις'] },
  auctions: { label: 'Auctions & storage', el: 'Δημοπρασίες', words: ['auction', 'storage unit', 'antique', 'pawn shop', 'collector'], factual: true, names: ['auctions', 'δημοπρασίες'] },
  truecrime: { label: 'True crime', el: 'Αληθινά εγκλήματα', words: ['true crime', 'serial killer'], factual: true, names: ['true crime', 'αληθινά εγκλήματα'] },
  space: { label: 'Space', el: 'Διάστημα', words: ['space', 'space travel', 'astronaut', 'space exploration'], names: ['space', 'διάστημα'] },
  heist: { label: 'Heists', el: 'Ληστείες', words: ['heist', 'bank robbery', 'robbery'], names: ['heist', 'heists', 'ληστεία', 'ληστείες'] },
  spy: { label: 'Spies', el: 'Κατάσκοποι', words: ['spy', 'espionage', 'secret agent'], names: ['spy', 'spies', 'κατάσκοποι', 'κατασκοπεία'] },
  biography: { label: 'Biographies', el: 'Βιογραφικά', parent: 'truestory', words: ['biography', 'biopic'], names: ['biography', 'biographies', 'biopic', 'βιογραφία', 'βιογραφίες', 'βιογραφικό', 'βιογραφικά', 'βιογραφική', 'βιογραφικές'] },
  truestory: { label: 'True stories', el: 'Αληθινές ιστορίες', words: ['based on true story', 'biography'], names: ['true story', 'αληθινή ιστορία', 'αληθινές ιστορίες'] },
};

/** Streaming services by name; TMDB gives the same service several IDs. */
export const PROVIDERS: Record<string, { label: string; ids: number[]; names: string[] }> = {
  netflix: { label: 'Netflix', ids: [8, 1796], names: ['netflix', 'νετφλιξ'] },
  prime: { label: 'Prime Video', ids: [9, 119, 2100], names: ['prime video', 'amazon prime', 'prime', 'amazon'] },
  disney: { label: 'Disney+', ids: [337], names: ['disney+', 'disney plus', 'disney'] },
  max: { label: 'HBO Max', ids: [1899, 384], names: ['hbo max', 'hbo', 'max'] },
  apple: { label: 'Apple TV+', ids: [350], names: ['apple tv+', 'apple tv', 'apple'] },
  skyshowtime: { label: 'SkyShowtime', ids: [1773], names: ['skyshowtime'] },
  cinobo: { label: 'Cinobo', ids: [1990], names: ['cinobo'] },
  ertflix: { label: 'ERTFLIX', ids: [], names: ['ertflix', 'ερτφλιξ'] },
  mubi: { label: 'MUBI', ids: [11], names: ['mubi'] },
};

export function fold(text: string): string {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/ς/g, 'σ').trim();
}

export function genreKeys(type: MediaType, ids: readonly number[]): string[] {
  return Object.entries(GENRES).filter(([, g]) => g[type] !== undefined && ids.includes(g[type]!)).map(([key]) => key);
}
