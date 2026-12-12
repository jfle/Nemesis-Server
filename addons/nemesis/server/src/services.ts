import { AuthService } from './auth/service.js';
import type { ServerConfig } from './config.js';
import type { Database } from './db/types.js';
import { HistoryService } from './history/service.js';
import { StremioImportService } from './import/service.js';
import { LibraryService } from './library/service.js';
import { ListsService } from './lists/service.js';
import { MetadataService } from './metadata/service.js';
import { RatingsService } from './ratings/service.js';
import { SettingsService } from './settings/service.js';
import { ReleasesService } from './releases/service.js';
import { ServerInfoService } from './server-info/service.js';
import type { FetchLike } from './util/fetch.js';

export interface Services {
  config: ServerConfig;
  db: Database;
  auth: AuthService;
  library: LibraryService;
  history: HistoryService;
  ratings: RatingsService;
  lists: ListsService;
  metadata: MetadataService;
  importer: StremioImportService;
  settings: SettingsService;
  releases: ReleasesService;
  serverInfo: ServerInfoService;
}

export interface CreateServicesOptions {
  now?: () => Date;
  fetch?: FetchLike;
}

export function createServices(db: Database, config: ServerConfig, options: CreateServicesOptions = {}): Services {
  const history = new HistoryService(db, config, { now: options.now });
  const library = new LibraryService(db, history);
  const ratings = new RatingsService(db);
  const lists = new ListsService(db);
  const auth = new AuthService(db, config, { now: options.now });
  const metadata = new MetadataService(db, config, { now: options.now, fetch: options.fetch });
  const importer = new StremioImportService(db, config, library, history, ratings, metadata);
  const settings = new SettingsService(db);
  const releases = new ReleasesService(db, library, metadata);
  const serverInfo = new ServerInfoService(db);

  return { config, db, auth, library, history, ratings, lists, metadata, importer, settings, releases, serverInfo };
}
