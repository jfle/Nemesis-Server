/**
 * The built-in browser console.
 *
 * One HTML document with inline CSS and JavaScript, served by the same Hono app
 * as the JSON API. That keeps Node and Cloudflare Workers deployments identical
 * (no static-asset pipeline, no `node:fs`) and means the console always talks to
 * the server it was loaded from.
 *
 * The client is deliberately dependency-free and uses `textContent` for all
 * library data, so titles from Stremio imports cannot inject markup.
 */

const CONSOLE_CSS = `
:root {
  --bg: #0b0d12;
  --panel: #121722;
  --panel-2: #182031;
  --line: #252e42;
  --text: #e8edf7;
  --muted: #8d99b0;
  --accent: #6c8cff;
  --accent-2: #8aa4ff;
  --ok: #3ddc97;
  --warn: #ffb454;
  --danger: #ff6b6b;
  --radius: 12px;
  --shadow: 0 18px 50px rgba(0, 0, 0, .45);
}
* { box-sizing: border-box; }
html, body { height: 100%; }
body {
  margin: 0;
  background: radial-gradient(1200px 700px at 10% -10%, #182136 0%, var(--bg) 55%) fixed;
  color: var(--text);
  font: 15px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  -webkit-font-smoothing: antialiased;
}
button, input, select, textarea { font: inherit; color: inherit; }
a { color: var(--accent-2); }
code, .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }

/* ------------------------------------------------------------------ login */
.login-wrap { min-height: 100%; display: grid; place-items: center; padding: 24px; }
.login-card {
  width: 100%; max-width: 460px; background: var(--panel); border: 1px solid var(--line);
  border-radius: 18px; padding: 32px; box-shadow: var(--shadow);
}
.login-brand { display: flex; align-items: center; gap: 12px; margin-bottom: 8px; }
.login-brand .mark { width: 40px; height: 40px; font-size: 19px; }
.login-card h1 { margin: 12px 0 4px; font-size: 24px; letter-spacing: -.02em; }
.login-card p { margin: 0 0 22px; color: var(--muted); }
.login-card form + form { margin-top: 22px; }
.login-divider { display: flex; align-items: center; gap: 12px; color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: .1em; margin: 24px 0 18px; }
.login-divider::before, .login-divider::after { content: ""; flex: 1; height: 1px; background: var(--line); }
.field { display: flex; flex-direction: column; gap: 6px; margin-bottom: 14px; }
.field label { font-size: 12px; color: var(--muted); text-transform: uppercase; letter-spacing: .08em; }
.field .hint { font-size: 12px; color: var(--muted); }

/* ------------------------------------------------------------------ shell */
.layout { display: flex; min-height: 100vh; }
.sidebar {
  width: 236px; flex: none; border-right: 1px solid var(--line);
  background: rgba(12, 16, 24, .72); backdrop-filter: blur(12px);
  display: flex; flex-direction: column; padding: 20px 14px; gap: 8px;
  position: sticky; top: 0; height: 100vh;
}
.brand { display: flex; align-items: center; gap: 11px; padding: 4px 8px 18px; }
.brand strong { display: block; font-size: 15px; letter-spacing: .01em; }
.brand small { display: block; color: var(--muted); font-size: 11px; }
.mark {
  width: 34px; height: 34px; flex: none; border-radius: 10px; display: grid; place-items: center;
  background: linear-gradient(145deg, #4f6bff, #9457ff); color: #fff; font-weight: 800;
  box-shadow: 0 6px 18px rgba(90, 100, 255, .35);
}
.nav {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.nav-item {
  display: flex; align-items: center; gap: 11px; width: 100%; padding: 10px 12px;
  border: 0; border-radius: 10px; background: transparent; color: var(--muted);
  cursor: pointer; text-align: left; font-size: 14px;
}
.nav-item:hover { background: var(--panel-2); color: var(--text); }
.nav-item.active { background: var(--panel-2); color: var(--text); box-shadow: inset 0 0 0 1px var(--line); }
.nav-item .ico { width: 20px; text-align: center; opacity: .9; }
.sidebar-foot { margin-top: auto; padding: 12px 6px 0; border-top: 1px solid var(--line); }
.sidebar-foot .who { font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sidebar-foot .who small { display: block; color: var(--muted); font-size: 11px; }

.content { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.topbar {
  display: flex; align-items: center; justify-content: space-between; gap: 16px;
  padding: 18px 30px; border-bottom: 1px solid var(--line);
  position: sticky; top: 0; z-index: 5;
  background: rgba(11, 13, 18, .78); backdrop-filter: blur(12px);
}
.crumb { display: flex; align-items: center; gap: 9px; font-size: 13px; color: var(--muted); }
.crumb .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--ok); box-shadow: 0 0 10px var(--ok); }
.top-actions { display: flex; gap: 8px; align-items: center; }
.view { padding: 28px 30px 70px; max-width: 1500px; width: 100%; }

/* ----------------------------------------------------------------- header */
.view-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 18px; flex-wrap: wrap; margin-bottom: 22px; }
.view-head h1 { margin: 0; font-size: 27px; letter-spacing: -.03em; }
.view-head p { margin: 4px 0 0; color: var(--muted); font-size: 13px; }
.discover-controls select,.discover-controls input[type="search"],.discover-controls input[type="text"] { width: auto; max-width: 100%; }
.discover-controls .field { margin: 0; gap: 3px; }
.discover-controls { margin-bottom: 12px; }
.discover-controls [hidden] { display:none; }
.discover-controls .check { color:var(--text); }
.toolbar { display: flex; gap: 9px; flex-wrap: wrap; align-items: center; }
.toolbar .grow { flex: 1; min-width: 180px; }
.section { margin-top: 34px; }
.section-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; margin-bottom: 14px; }
.section-head h2 { margin: 0; font-size: 17px; letter-spacing: -.01em; }
.section-head .sub { color: var(--muted); font-size: 12px; }

/* ---------------------------------------------------------------- controls */
.btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 7px;
  padding: 9px 15px; border-radius: 9px; border: 1px solid var(--line);
  background: var(--panel-2); color: var(--text); cursor: pointer; font-size: 13.5px;
  transition: background .15s, border-color .15s, transform .05s; white-space: nowrap;
}
.btn:hover { background: #202a3d; border-color: #34405a; }
.btn:active { transform: translateY(1px); }
.btn:disabled { opacity: .5; cursor: not-allowed; }
.btn.primary { background: linear-gradient(145deg, #5877ff, #7a5cff); border-color: transparent; font-weight: 600; }
.btn.primary:hover { filter: brightness(1.08); }
.btn.ghost { background: transparent; }
.btn.danger { color: var(--danger); border-color: rgba(255, 107, 107, .35); background: rgba(255, 107, 107, .08); }
.btn.small { padding: 5px 10px; font-size: 12px; border-radius: 7px; }
.btn.active { border-color: var(--accent); color: var(--accent-2); background: rgba(108, 140, 255, .12); }
input[type="text"], input[type="search"], input[type="number"], input[type="email"], input[type="password"], select, textarea {
  width: 100%; padding: 9px 11px; border-radius: 9px; border: 1px solid var(--line);
  background: #0e131d; color: var(--text); outline: none;
}
input:focus, select:focus, textarea:focus { border-color: var(--accent); box-shadow: 0 0 0 3px rgba(108, 140, 255, .15); }
textarea { min-height: 84px; resize: vertical; }
.check { display: inline-flex; align-items: center; gap: 8px; color: var(--muted); font-size: 13px; cursor: pointer; user-select: none; }
.check input { width: 15px; height: 15px; accent-color: var(--accent); }
.row { display: flex; gap: 10px; flex-wrap: wrap; align-items: flex-end; }
.row > * { flex: 0 1 auto; }

/* ------------------------------------------------------------------ cards */
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(154px, 1fr)); gap: 18px; }
.card {
  display: flex; flex-direction: column; gap: 8px; padding: 0; border: 0; background: transparent;
  color: var(--text); text-align: left; cursor: pointer; border-radius: var(--radius);
}
.card:hover .poster { border-color: #3f4d6d; transform: translateY(-2px); }
.poster {
  position: relative; width: 100%; aspect-ratio: 2 / 3; border-radius: var(--radius); overflow: hidden;
  border: 1px solid var(--line); background: linear-gradient(160deg, #1c2436, #11151f);
  transition: border-color .15s, transform .15s; display: grid; place-items: center;
}
.poster img { width: 100%; height: 100%; object-fit: cover; display: block; }
.poster-fallback { font-size: 26px; font-weight: 800; color: #5b6b8c; letter-spacing: .04em; }
.card-title { font-size: 13.5px; font-weight: 600; line-height: 1.3; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.card-sub { font-size: 11.5px; color: var(--muted); }
.card-wrap { position: relative; }
.card-check {
  position: absolute; top: 8px; right: 8px; z-index: 3; cursor: pointer;
  background: rgba(10, 13, 20, .78); border: 1px solid var(--line); border-radius: 8px; padding: 5px 7px;
  display: inline-flex; backdrop-filter: blur(4px);
}
.card-check input { width: 16px; height: 16px; accent-color: var(--accent); margin: 0; }
.bulk-bar {
  display: flex; gap: 9px; align-items: center; flex-wrap: wrap; margin-bottom: 18px;
  border: 1px solid var(--line); background: var(--panel); border-radius: var(--radius); padding: 11px 14px; font-size: 13.5px;
}
.badges { position: absolute; inset: auto 7px 7px 7px; display: flex; gap: 5px; flex-wrap: wrap; }
.badge { font-size: 10px; font-weight: 700; padding: 3px 6px; border-radius: 5px; background: rgba(10, 13, 20, .82); color: var(--text); backdrop-filter: blur(4px); border: 1px solid rgba(255,255,255,.08); }
.badge.ok { color: var(--ok); }
.badge.prog { color: var(--warn); }

.empty { border: 1px dashed var(--line); border-radius: var(--radius); padding: 38px; text-align: center; color: var(--muted); }
.empty strong { display: block; color: var(--text); margin-bottom: 5px; font-size: 15px; }
.loading { color: var(--muted); padding: 26px 4px; }
.error-box { border: 1px solid rgba(255,107,107,.35); background: rgba(255,107,107,.08); color: #ffc9c9; border-radius: var(--radius); padding: 16px 18px; }
.error-box strong { display: block; margin-bottom: 4px; }

/* ------------------------------------------------------------------ table */
.table-wrap { overflow-x: auto; border: 1px solid var(--line); border-radius: var(--radius); }
table { width: 100%; border-collapse: collapse; font-size: 13.5px; min-width: 560px; }
thead th { text-align: left; padding: 11px 14px; color: var(--muted); font-size: 11px; text-transform: uppercase; letter-spacing: .08em; background: var(--panel); border-bottom: 1px solid var(--line); font-weight: 600; }
tbody td { padding: 11px 14px; border-bottom: 1px solid rgba(37, 46, 66, .6); vertical-align: middle; }
tbody tr:last-child td { border-bottom: 0; }
tbody tr:hover { background: rgba(24, 32, 49, .5); }
td.num { font-variant-numeric: tabular-nums; text-align: right; }
.title-link { background: none; border: 0; padding: 0; color: var(--text); cursor: pointer; text-align: left; font-weight: 600; }
.title-link:hover { color: var(--accent-2); }
.muted { color: var(--muted); }

/* ------------------------------------------------------------------- stats */
.stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 14px; }
.stat { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius); padding: 16px 18px; }
.stat .label { font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: .08em; }
.stat .value { font-size: 25px; font-weight: 700; margin-top: 4px; font-variant-numeric: tabular-nums; }
.stat .note { font-size: 12px; color: var(--muted); }
.activity { display: flex; align-items: flex-end; justify-content: flex-start; gap: 5px; height: 90px; padding: 12px; background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius); overflow: hidden; }
.activity .bar { flex: 1 1 0; min-width: 4px; max-width: 42px; background: linear-gradient(180deg, var(--accent), #3f55c9); border-radius: 3px 3px 0 0; opacity: .85; }
.activity-empty { color: var(--muted); font-size: 13px; align-self: center; margin: auto; }

/* -------------------------------------------------------------- watch rows */
.watch-row { display: flex; gap: 14px; align-items: center; background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius); padding: 12px; }
.watch-row + .watch-row { margin-top: 10px; }
.watch-row .thumb { width: 54px; height: 78px; flex: none; border-radius: 8px; overflow: hidden; background: var(--panel-2); display: grid; place-items: center; color: #55658a; font-weight: 700; }
.watch-row .thumb img { width: 100%; height: 100%; object-fit: cover; }
.watch-row .grow { flex: 1; min-width: 0; }
.watch-row .name { font-weight: 600; font-size: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.watch-row .meta { font-size: 12px; color: var(--muted); }
.progress { height: 5px; border-radius: 99px; background: #202a3d; overflow: hidden; margin-top: 8px; }
.progress > span { display: block; height: 100%; background: linear-gradient(90deg, var(--accent), #a06bff); }

/* ------------------------------------------------------------------ lists */
.split { display: grid; grid-template-columns: 300px 1fr; gap: 20px; align-items: start; }
.panel { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius); }
.panel-pad { padding: 16px; }
.list-nav { display: flex; flex-direction: column; gap: 4px; }
.list-nav button { display: flex; justify-content: space-between; gap: 10px; width: 100%; text-align: left; padding: 10px 12px; border-radius: 8px; border: 0; background: transparent; color: var(--muted); cursor: pointer; font-size: 13.5px; }
.list-nav button:hover { background: var(--panel-2); color: var(--text); }
.list-nav button.active { background: var(--panel-2); color: var(--text); box-shadow: inset 0 0 0 1px var(--line); }
.list-nav .count { font-size: 11px; color: var(--muted); }
.list-items { display: flex; flex-direction: column; gap: 8px; }
.list-item { display: flex; gap: 12px; align-items: center; padding: 10px 12px; border: 1px solid var(--line); border-radius: 10px; background: #0e131d; }
.list-item .pos { width: 22px; text-align: center; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.list-item .grow { flex: 1; min-width: 0; }
.list-item .name { font-weight: 600; font-size: 13.5px; }
.list-item .note { font-size: 12px; color: var(--muted); }
.list-item.profile-item { flex-wrap: wrap; align-items: flex-start; }
.list-item.profile-item .grow { flex: 1 1 100%; }
.profile-actions { display: flex; flex-wrap: wrap; gap: 6px; width: 100%; }
.profile-actions .btn { flex: 1 1 auto; justify-content: center; white-space: nowrap; }
.backdrop { height: 190px; overflow: hidden; border-bottom: 1px solid var(--line); background: #0e131d; flex: none; }
.backdrop img { width: 100%; height: 100%; object-fit: cover; display: block; }
.facts { margin-bottom: 20px; }
.cast-row { display: flex; gap: 14px; flex-wrap: wrap; }
.cast-card { width: 92px; text-align: center; }
.cast-photo {
  height: 118px; border-radius: 10px; overflow: hidden; background: var(--panel-2);
  display: grid; place-items: center; color: #5b6b8c; font-weight: 800; font-size: 20px;
}
.cast-photo img { width: 100%; height: 100%; object-fit: cover; display: block; }
.cast-name {
  font-size: 12px; font-weight: 600; margin-top: 6px; line-height: 1.25;
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
}
.cast-char {
  font-size: 11px; color: var(--muted); line-height: 1.25;
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
}
.season { border: 1px solid var(--line); border-radius: 10px; margin-bottom: 10px; overflow: hidden; }
.season-head-btn {
  display: flex; justify-content: space-between; align-items: baseline; gap: 10px; width: 100%;
  padding: 11px 14px; background: var(--panel); border: 0; color: var(--text);
  font-weight: 600; cursor: pointer; text-align: left;
}
.season-head-btn:hover { background: var(--panel-2); }
.season-body { padding: 12px; display: flex; flex-direction: column; gap: 8px; }
.ep-thumb {
  width: 132px; height: 74px; flex: none; border-radius: 8px; overflow: hidden;
  background: var(--panel-2); display: grid; place-items: center; color: #55658a; font-weight: 700; font-size: 12px;
}
.ep-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
.ep-row { cursor: pointer; }
.ep-overview { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
@media (max-width: 640px) { .ep-thumb { width: 96px; height: 54px; } }

/* ------------------------------------------------------------------ modal */
.modal-backdrop { position: fixed; inset: 0; background: rgba(4, 6, 10, .72); backdrop-filter: blur(4px); display: grid; place-items: center; padding: 24px; z-index: 40; overflow-y: auto; overscroll-behavior: contain; }
.modal { width: 100%; max-width: 720px; background: var(--panel); border: 1px solid var(--line); border-radius: 18px; box-shadow: var(--shadow); overflow: hidden; max-height: calc(100vh - 48px); display: flex; flex-direction: column; }
/* The content wrapper is itself a flex item of .modal: without min-height:0
   on both it and .modal-body, tall content (opened seasons, cast) forces the
   modal past the viewport instead of scrolling inside .modal-body. */
.modal > div { display: flex; flex-direction: column; min-height: 0; flex: 1 1 auto; }
.modal-head { display: flex; gap: 18px; padding: 22px; border-bottom: 1px solid var(--line); flex: none; }
.modal-head .poster { width: 116px; flex: none; }
.modal-head h2 { margin: 0 0 4px; font-size: 21px; letter-spacing: -.02em; }
.modal-head .meta { color: var(--muted); font-size: 12.5px; }
.modal-head .overview { margin: 12px 0 0; color: #c3ccdd; font-size: 13.5px; max-height: 120px; overflow: auto; }
.modal-body { padding: 20px 22px; overflow-y: auto; flex: 1 1 auto; min-height: 0; overscroll-behavior: contain; }
.modal-foot { padding: 16px 22px; border-top: 1px solid var(--line); display: flex; justify-content: space-between; gap: 10px; flex-wrap: wrap; flex: none; }
.modal-close { margin-left: auto; align-self: flex-start; }
.field-row { display: flex; gap: 12px; flex-wrap: wrap; }
.field-row .field { flex: 1; min-width: 120px; }
.rating-line { display: flex; gap: 10px; align-items: flex-end; }
.rating-line .field { flex: 1; max-width: 160px; margin-bottom: 0; }

/* ------------------------------------------------------------------ toasts */
.toasts { position: fixed; right: 20px; bottom: 20px; display: flex; flex-direction: column; gap: 9px; z-index: 80; max-width: min(420px, calc(100vw - 40px)); }
.toast { padding: 12px 15px; border-radius: 10px; background: #1b2333; border: 1px solid var(--line); box-shadow: var(--shadow); font-size: 13.5px; animation: toast-in .18s ease-out; }
.toast.error { border-color: rgba(255, 107, 107, .45); color: #ffc9c9; }
.toast.ok { border-color: rgba(61, 220, 151, .4); color: #b9f5da; }
.toast.out { opacity: 0; transform: translateY(6px); transition: opacity .25s, transform .25s; }
@keyframes toast-in { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }

.banner { border: 1px solid rgba(255, 180, 84, .3); background: rgba(255, 180, 84, .08); color: #ffe0b3; padding: 13px 16px; border-radius: var(--radius); font-size: 13px; margin-bottom: 20px; }
.kv { display: grid; grid-template-columns: 150px 1fr; gap: 8px 16px; font-size: 13.5px; }
.kv dt { color: var(--muted); }
.kv dd { margin: 0; overflow-wrap: anywhere; }
.drop { border: 1px dashed #33405c; border-radius: var(--radius); padding: 26px; text-align: center; color: var(--muted); }
.drop strong { color: var(--text); }
.hidden { display: none !important; }

@media (max-width: 900px) {
  .layout { flex-direction: column; }
  .sidebar { width: 100%; height: auto; position: static; flex-direction: row; align-items: center; overflow-x: auto; padding: 10px; gap: 4px; }
  .brand { padding: 0 10px 0 4px; }
  .brand div { display: none; }
  .nav { flex-direction: row; }
  .nav-item { width: auto; padding: 8px 10px; }
  .nav-item .label { display: none; }
  .sidebar-foot { margin: 0 0 0 auto; border: 0; padding: 0; }
  .sidebar-foot .who { display: none; }
  .view, .topbar { padding-left: 16px; padding-right: 16px; }
  .split { grid-template-columns: 1fr; }
}
`;

import { OPERATIONS } from './operations.js';
import { PLAYER, PLAYER_EXTRA_CSS } from './player.js';
const CONSOLE_JS = `

'use strict';
(function () {
  var TOKEN_KEY = 'nemesis.access';
  var REFRESH_KEY = 'nemesis.refresh';
  var DEVSUB_KEY = 'nemesis.devsub';
  var app = document.getElementById('app');
  var modalRoot = document.getElementById('modal-root');
  var toastRoot = document.getElementById('toasts');

  var state = {
    token: localStorage.getItem(TOKEN_KEY) || '',
    refresh: localStorage.getItem(REFRESH_KEY) || '',
    devSub: localStorage.getItem(DEVSUB_KEY) || '',
    me: null,
    view: 'library',
    libraries: [],
    libraryId: null,
    libraryItems: [],
    libraryTotal: 0,
    libraryOffset: 0,
    libraryLimit: 60,
    librarySearch: '',
    libraryMediaType: '',
    libraryWatchedFilter: '',
    librarySort: 'added_desc',
    libraryGenre: '',
    libraryYearMin: '',
    libraryYearMax: '',
    libraryNeedsReload: false,
    selectedItems: {},
    realtimeAbort: null,
    showHidden: false,
    history: [],
    historyTotal: 0,
    continueWatching: [],
    stats: null,
    lists: [],
    activeList: null,
    ratings: [],
    ratingsTotal: 0,
    favorites: [],
    favoritesTotal: 0,
    profiles: [],
    sessions: [],
    importResult: null,
    importJobs: [],
    metadataEnabled: false,
    dirty: false,
    index: {}
  };

  ${PLAYER}
  ${OPERATIONS}
  var NAV = [
    ['player','Web player','▶'],
    ['discover','Discover','◈'],
    ['library', 'Library', '▦'],
    ['history', 'History', '◷'],
    ['lists', 'Lists', '≡'],
    ['ratings', 'Ratings', '★'],
    ['import', 'Import', '⇪'],
    ['sensors','Sensors','∿'],
    ['operations','Operations','◎'],
    ['account', 'Account', '◎']
  ];

  // Base path when served under a proxy prefix (Home Assistant ingress:
  // /api/hassio_ingress/<token>/, incl. via Nabu Casa HTTPS remote UI).
  // At the root this is '' so API URLs stay /api/….
  var API_PREFIX = (function () {
    var path = location.pathname || '/';
    if(path.endsWith('/web-player')) path=path.slice(0,-11);
    else if (path.slice(-8) === '/console') path = path.slice(0, -8);
    else if (path.slice(-7) === '/device') path = path.slice(0, -7);
    else if (path.slice(-1) === '/') path = path.slice(0, -1);
    return path;
  })();
  function apiUrl(path) {
    return API_PREFIX + '/api' + path;
  }

  // ------------------------------------------------------------------ helpers

  function el(tag, props) {
    var node = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (key) {
        var value = props[key];
        if (value === undefined || value === null || value === false) return;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = String(value);
        else if (key === 'html') node.innerHTML = value;
        else if (key === 'dataset') {
          Object.keys(value).forEach(function (name) { node.dataset[name] = value[name]; });
        } else if (key.indexOf('on') === 0 && typeof value === 'function') {
          node.addEventListener(key.slice(2).toLowerCase(), value);
        } else {
          node.setAttribute(key, value === true ? '' : String(value));
        }
      });
    }
    for (var index = 2; index < arguments.length; index += 1) append(node, arguments[index]);
    return node;
  }

  function append(node, child) {
    if (child === null || child === undefined || child === false) return;
    if (Array.isArray(child)) {
      child.forEach(function (entry) { append(node, entry); });
      return;
    }
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }

  function initials(title) {
    return String(title || '?').trim().split(' ').map(function (word) { return word.charAt(0); }).join('').slice(0, 2).toUpperCase() || '?';
  }

  function formatDate(value) {
    if (!value) return '—';
    var date = new Date(value);
    if (isNaN(date.getTime())) return value;
    return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  }

  function formatDateTime(value) {
    if (!value) return '—';
    var date = new Date(value);
    if (isNaN(date.getTime())) return value;
    return date.toLocaleString();
  }

  function formatMinutes(minutes) {
    var value = Number(minutes || 0);
    if (value < 60) return Math.round(value) + 'm';
    var hours = Math.floor(value / 60);
    var rest = Math.round(value % 60);
    return hours + 'h' + (rest ? ' ' + rest + 'm' : '');
  }

  function targetLabel(mediaType, season, episode) {
    if (mediaType !== 'series') return 'Movie';
    if (season === null || season === undefined) return 'Series';
    return 'S' + season + (episode === null || episode === undefined ? '' : 'E' + episode);
  }

  function toast(message, kind) {
    var node = el('div', { class: 'toast ' + (kind || '') }, message);
    toastRoot.append(node);
    setTimeout(function () {
      node.classList.add('out');
      setTimeout(function () { node.remove(); }, 300);
    }, 3600);
  }

  function errorBox(error) {
    return el('div', { class: 'error-box' },
      el('strong', { text: 'Something went wrong' }),
      el('div', { text: error && error.message ? error.message : String(error) }));
  }

  function emptyBox(title, message) {
    return el('div', { class: 'empty' }, el('strong', { text: title }), el('div', { text: message }));
  }

  // ---------------------------------------------------------------------- api

  function saveTokens(access, refresh) {
    state.token = access || '';
    state.refresh = refresh || '';
    if (state.token) localStorage.setItem(TOKEN_KEY, state.token); else localStorage.removeItem(TOKEN_KEY);
    if (state.refresh) localStorage.setItem(REFRESH_KEY, state.refresh); else localStorage.removeItem(REFRESH_KEY);
  }

  function rawRequest(path, options) {
    options = options || {};
    var init = { method: options.method || 'GET', headers: {} };
    if (options.auth !== false && state.token) init.headers.Authorization = 'Bearer ' + state.token;
    if (options.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }
    return fetch(apiUrl(path), init).then(function (response) {
      return response.text().then(function (text) {
        var data = null;
        if (text) { try { data = JSON.parse(text); } catch (parseError) { data = text; } }
        if (response.ok) return data;
        var message = data && data.error && data.error.message ? data.error.message : 'Request failed (' + response.status + ')';
        var error = new Error(message);
        error.status = response.status;
        error.data = data;
        throw error;
      });
    });
  }

  function refreshSession() {
    return fetch(apiUrl('/auth/refresh'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: state.refresh })
    }).then(function (response) {
      if (!response.ok) throw new Error('Session expired');
      return response.json();
    }).then(function (data) {
      saveTokens(data.accessToken, data.refreshToken);
      return data;
    });
  }

  function api(path, options) {
    options = options || {};
    return rawRequest(path, options).catch(function (error) {
      if (error.status === 401 && state.refresh && !options.retried) {
        return refreshSession().then(function () {
          var next = {};
          Object.keys(options).forEach(function (key) { next[key] = options[key]; });
          next.retried = true;
          return rawRequest(path, next);
        });
      }
      throw error;
    });
  }

  // --------------------------------------------------------------- realtime

  function stopRealtime() {
    if (state.realtimeAbort) {
      try { state.realtimeAbort.abort(); } catch (ignored) { /* already closed */ }
      state.realtimeAbort = null;
    }
  }

  function startRealtime() {
    stopRealtime();
    if (!state.token) return;
    var controller = new AbortController();
    state.realtimeAbort = controller;
    var attempts = 0;
    (async function () {
      for (;;) {
        if (controller.signal.aborted) return;
        try {
          var response = await fetch(apiUrl('/events'), {
            headers: { Authorization: 'Bearer ' + state.token },
            signal: controller.signal
          });
          if (response.status === 401 && state.refresh && attempts < 2) {
            attempts += 1;
            await refreshSession();
            continue;
          }
          if (!response.ok || !response.body) return;
          attempts = 0;
          var reader = response.body.getReader();
          var decoder = new TextDecoder();
          var buffer = '';
          var debounce = null;
          for (;;) {
            var chunk = await reader.read();
            if (chunk.done) break;
            buffer += decoder.decode(chunk.value, { stream: true });
            var at;
            while ((at = buffer.indexOf(String.fromCharCode(10, 10))) >= 0) {
              var block = buffer.slice(0, at);
              buffer = buffer.slice(at + 2);
              if (block.indexOf('event: change') >= 0) {
                if (debounce) clearTimeout(debounce);
                debounce = setTimeout(function () {
                  if (document.getElementById('view')) renderView();
                }, 600);
              }
            }
          }
          return;
        } catch (error) {
          if (controller.signal.aborted) return;
          if (attempts < 2 && state.refresh) {
            attempts += 1;
            try {
              await refreshSession();
              continue;
            } catch (refreshError) {
              return;
            }
          }
          return;
        }
      }
    })();
  }

  async function downloadAuthenticated(path, filename) {
    var response = await fetch(apiUrl(path), { headers: { Authorization: 'Bearer ' + state.token } });
    if (response.status === 401 && state.refresh) {
      await refreshSession();
      response = await fetch(apiUrl(path), { headers: { Authorization: 'Bearer ' + state.token } });
    }
    if (!response.ok) throw new Error('Download failed (' + response.status + ')');
    var blob = await response.blob();
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }

  // ----------------------------------------------------------------- -- modal

  function closeModal() {
    modalRoot.replaceChildren();
    document.removeEventListener('keydown', onEscape);
    if (state.dirty) {
      state.dirty = false;
      renderView();
    }
  }

  function onEscape(event) {
    if (event.key === 'Escape') closeModal();
  }

  function openModal(content, options) {
    options = options || {};
    modalRoot.replaceChildren();
    var overlay = el('div', { class: 'modal-backdrop' });
    var card = el('div', { class: 'modal' }, content);
    overlay.append(card);
    overlay.addEventListener('click', function (event) {
      if (event.target === overlay && options.dismissible !== false) closeModal();
    });
    modalRoot.append(overlay);
    document.addEventListener('keydown', onEscape);
    return card;
  }

  function modalHeader(title, subtitle) {
    return el('div', { class: 'modal-head' },
      el('div', { style: 'flex:1;min-width:0' },
        el('h2', { text: title }),
        el('div', { class: 'meta', text: subtitle || '' })),
      el('button', { class: 'btn ghost small modal-close', type: 'button', onclick: closeModal }, 'Close'));
  }

  // ------------------------------------------------------------------- login

  function devLoginEnabled() {
    return document.body.dataset.devLogin === '1';
  }

  // Home Assistant ingress sessions are already authenticated by HA, so
  // exchange that identity for an AtlasMedia session without showing a form.
  // Fails quietly everywhere else (direct port, Workers, standalone).
  async function tryIngressBootstrap() {
    if (state.token) return false;
    try {
      var response = await fetch(apiUrl('/auth/ingress'), {
        method: 'POST',
        headers: { 'X-Nemesis-Ingress': '1' }
      });
      if (!response.ok) return false;
      var result = await response.json();
      if (!result || !result.accessToken) return false;
      saveTokens(result.accessToken, result.refreshToken);
      return true;
    } catch (error) {
      return false;
    }
  }

  function renderLogin() {
    var devForm = null;
    if (devLoginEnabled()) {
      devForm = el('form', { id: 'dev-form' },
        el('div', { class: 'login-divider' }, 'Development login'),
        el('div', { class: 'field' },
          el('label', { text: 'Account id' }),
          el('input', { type: 'text', name: 'sub', value: state.devSub || 'local-user', autocomplete: 'off', required: true }),
          el('span', { class: 'hint', text: 'Any stable string identifies this local dev account.' })),
        el('div', { class: 'field-row' },
          el('div', { class: 'field' },
            el('label', { text: 'Email (optional)' }),
            el('input', { type: 'email', name: 'email', placeholder: 'viewer@example.com' })),
          el('div', { class: 'field' },
            el('label', { text: 'Profile name' }),
            el('input', { type: 'text', name: 'name', placeholder: 'Dev Viewer' }))),
        el('button', { class: 'btn primary', type: 'submit', style: 'width:100%' }, 'Open console'));
      devForm.addEventListener('submit', async function (event) {
        event.preventDefault();
        var form = event.currentTarget;
        var sub = form.elements.sub.value.trim();
        if (!sub) { toast('Account id is required', 'error'); return; }
        var button = form.querySelector('button');
        button.disabled = true;
        button.textContent = 'Signing in…';
        try {
          var result = await rawRequest('/dev/login', {
            method: 'POST',
            auth: false,
            body: {
              sub: sub,
              email: form.elements.email.value.trim() || undefined,
              name: form.elements.name.value.trim() || undefined
            }
          });
          saveTokens(result.accessToken, result.refreshToken);
          state.devSub = sub;
          localStorage.setItem(DEVSUB_KEY, sub);
          await afterLogin();
        } catch (error) {
          toast(error.message, 'error');
          button.disabled = false;
          button.textContent = 'Open console';
        }
      });
    }

    var tokenForm = el('form', { id: 'token-form' },
      el('div', { class: 'login-divider' }, 'Paste a token'),
      el('div', { class: 'field' },
        el('label', { text: 'Access token' }),
        el('textarea', { name: 'token', placeholder: 'eyJhbGciOi…', required: true })),
      el('div', { class: 'field' },
        el('label', { text: 'Refresh token (optional)' }),
        el('input', { type: 'text', name: 'refresh', placeholder: 'rt_…' })),
      el('button', { class: 'btn', type: 'submit', style: 'width:100%' }, 'Use token'));
    tokenForm.addEventListener('submit', async function (event) {
      event.preventDefault();
      var form = event.currentTarget;
      saveTokens(form.elements.token.value.trim(), form.elements.refresh.value.trim());
      try {
        await afterLogin();
      } catch (error) {
        saveTokens('', '');
        toast(error.message, 'error');
      }
    });

    var notice = devLoginEnabled() ? null :
      el('div', { class: 'banner' },
        'Password-less development login is disabled. Sign in through Home Assistant ingress, or paste an access token from a paired session. Set NEMESIS_ALLOW_INSECURE_CONFIG=1 on a local server to enable the form above.');

    app.replaceChildren(el('div', { class: 'login-wrap' },
      el('div', { class: 'login-card' },
        el('div', { class: 'login-brand' }, el('div', { class: 'mark', text: 'A' }), el('strong', { text: 'AtlasMedia' })),
        el('h1', { text: 'Local console' }),
        el('p', { text: 'Inspect and edit this server: library, viewing history, ratings, lists and imports.' }),
        notice,
        pairBrowser(), devForm,
        tokenForm)));

  }

  async function afterLogin() {
    state.me = await api('/auth/me');
    state.profiles = (await api('/profiles')).profiles;
    renderShell();
    startRealtime();
  }

  async function signOut(silent) {
    stopRealtime();
    if (!silent) {
      try { await api('/auth/logout', { method: 'POST', body: {} }); } catch (error) { /* session may already be gone */ }
    }
    saveTokens('', '');
    state.me = null;
    state.view = 'library';
    renderLogin();
  }

  // ------------------------------------------------------------------- shell

  function renderShell() {
    var nav = el('nav', { class: 'nav' },
      NAV.map(function (entry) {
        return el('button', {
          class: 'nav-item' + (state.view === entry[0] ? ' active' : ''),
          type: 'button',
          dataset: { view: entry[0] },
          onclick: function () { navigate(entry[0]); }
        }, el('span', { class: 'ico', text: entry[2] }), el('span', { class: 'label', text: entry[1] }));
      }));

    var who = state.me && state.me.profile ? state.me.profile.name : 'Signed in';

    app.replaceChildren(el('div', { class: 'layout' },
      el('aside', { class: 'sidebar' },
        el('div', { class: 'brand' }, el('div', { class: 'mark', text: 'A' }), el('div', null, el('strong', { text: 'AtlasMedia' }), el('small', { text: 'local console' }))),
        nav,
        el('a', { class: 'btn small', href: API_PREFIX + '/', style: 'margin:12px 0;text-align:center;text-decoration:none' }, '▶ Open AtlasMedia Player'),
        el('div', { class: 'sidebar-foot' },
          el('div', { class: 'who' }, who, el('small', { text: state.me && state.me.email ? state.me.email : '' })),
          el('button', { class: 'btn ghost small', type: 'button', style: 'margin-top:8px;width:100%', onclick: function () { signOut(false); } }, 'Sign out'))),
      el('main', { class: 'content' },
        el('header', { class: 'topbar' },
          el('div', { class: 'crumb' }, el('span', { class: 'dot' }), el('span', { id: 'crumb-text', text: labelFor(state.view) })),
          el('div', { class: 'top-actions', id: 'top-actions' })),
        el('div', { id: 'pairing-banner' }),
        el('section', { class: 'view', id: 'view' }))));

    renderView();
    startPairingWatch();
  }

  // --------------------------------------------------------- device pairing
  // A TV showing a pairing code waits here until a signed-in user approves it.

  function startPairingWatch() {
    if (state.pairingTimer) clearInterval(state.pairingTimer);
    refreshPendingPairings();
    state.pairingTimer = setInterval(function () {
      if (!document.getElementById('pairing-banner') || !state.token) {
        clearInterval(state.pairingTimer);
        state.pairingTimer = null;
        return;
      }
      refreshPendingPairings();
    }, 5000);
  }

  async function refreshPendingPairings() {
    var host = document.getElementById('pairing-banner');
    if (!host || host.dataset.busy) return;
    var result;
    try { result = await api('/auth/device/pending'); } catch (ignored) { return; }
    host = document.getElementById('pairing-banner');
    if (!host || host.dataset.busy) return;
    var devices = (result && result.devices) || [];
    host.replaceChildren.apply(host, devices.map(function (device) {
      var label = (device.deviceName || 'A device') + (device.platform ? ' (' + device.platform + ')' : '');
      return el('div', { class: 'banner', style: 'display:flex;align-items:center;gap:12px;flex-wrap:wrap' },
        el('span', { style: 'flex:1;min-width:200px', text: label + ' wants to pair with ' + device.profileName + '’s library. Check that it shows the code ' + device.userCode + '.' }),
        approve('Approve', false), device.ownProfile ? null : approve('Use my library', true));
      function approve(text, own) {
        return el('button', {
          class: 'btn small' + (own ? '' : ' primary'), type: 'button', onclick: async function (event) {
            var button = event.currentTarget;
            button.disabled = true;
            host.dataset.busy = '1';
            try {
              var done = await api('/auth/device/approve', { method: 'POST', body: { userCode: device.userCode, ownProfile: own } });
              toast(label + ' is paired with ' + done.profileName + '’s library.', 'ok');
            } catch (error) {
              toast(error && error.message ? error.message : 'Could not approve this device.', 'error');
            } finally {
              delete host.dataset.busy;
              refreshPendingPairings();
            }
          }
        }, text);
      }
    }));
  }

  function labelFor(view) {
    for (var index = 0; index < NAV.length; index += 1) {
      if (NAV[index][0] === view) return NAV[index][1];
    }
    return 'AtlasMedia';
  }

  function navigate(view) {
    state.view = view;
    if (location.hash !== '#' + view) history.replaceState(null, '', '#' + view);
    var crumb = document.getElementById('crumb-text');
    if (crumb) crumb.textContent = labelFor(view);
    Array.prototype.forEach.call(document.querySelectorAll('.nav-item'), function (node) {
      node.classList.toggle('active', node.dataset.view === view);
    });
    renderView();
  }

  function setTopActions(nodes) {
    var host = document.getElementById('top-actions');
    if (!host) return;
    host.replaceChildren();
    (nodes || []).forEach(function (node) { host.append(node); });
  }

  async function renderView() {
    var root = document.getElementById('view');
    if (!root) { renderShell(); return; }
    setTopActions([]);
    root.replaceChildren(el('div', { class: 'loading', text: 'Loading…' }));
    var loader = VIEWS[state.view] || VIEWS.library;
    try {
      await loader(root);
    } catch (error) {
      root.replaceChildren(errorBox(error));
    }
  }

  // ------------------------------------------------------------------ lookup

  function indexFor(mediaType, tmdbId) {
    return state.index[mediaType + ':' + tmdbId] || null;
  }

  async function ensureIndex() {
    if (!state.libraryId) return;
    var page = await api('/libraries/' + state.libraryId + '/items?limit=200');
    var index = {};
    page.items.forEach(function (item) { index[item.mediaType + ':' + item.tmdbId] = item; });
    state.index = index;
  }

  function displayTitle(mediaType, tmdbId) {
    var item = indexFor(mediaType, tmdbId);
    return item ? item.title : tmdbId;
  }

  function displayPoster(mediaType, tmdbId) {
    var item = indexFor(mediaType, tmdbId);
    return item ? item.poster : null;
  }

  // ----------------------------------------------------------------- library

  async function loadLibraries() {
    var result = await api('/libraries');
    state.libraries = result.libraries;
    var exists = state.libraries.some(function (library) { return library.id === state.libraryId; });
    if (!exists) {
      var preferred = state.libraries.filter(function (library) { return library.isDefault; })[0] || state.libraries[0];
      state.libraryId = preferred ? preferred.id : null;
      state.libraryItems = [];
      state.libraryOffset = 0;
      state.index = {};
    }
  }

  // ------------------------------------------------------------ bulk actions

  function renderBulkBar() {
    var host = document.getElementById('bulk-bar');
    if (!host) return;
    var ids = Object.keys(state.selectedItems);
    host.replaceChildren();
    if (!ids.length) {
      host.classList.add('hidden');
      return;
    }
    host.classList.remove('hidden');
    host.append(
      el('strong', { text: ids.length + ' selected' }),
      el('button', { class: 'btn small', type: 'button', onclick: function () { bulkAction('hide'); } }, 'Hide'),
      el('button', { class: 'btn small', type: 'button', onclick: function () { bulkAction('unhide'); } }, 'Unhide'),
      el('button', { class: 'btn small', type: 'button', onclick: function () { bulkAction('watched'); } }, 'Mark watched'),
      el('button', { class: 'btn danger small', type: 'button', onclick: function () { bulkAction('remove'); } }, 'Remove'),
      el('button', {
        class: 'btn ghost small', type: 'button',
        onclick: function () { state.selectedItems = {}; renderBulkBar(); renderView(); }
      }, 'Clear selection'));
  }

  async function bulkAction(action) {
    var ids = Object.keys(state.selectedItems);
    if (!ids.length) return;
    if (action === 'remove' && !confirm('Remove ' + ids.length + ' item(s) from this library?')) return;
    var failed = 0;
    for (var i = 0; i < ids.length; i += 1) {
      var id = ids[i];
      try {
        if (action === 'hide') await api('/library/items/' + id + '/state', { method: 'PATCH', body: { hidden: true } });
        else if (action === 'unhide') await api('/library/items/' + id + '/state', { method: 'PATCH', body: { hidden: false } });
        else if (action === 'watched') await api('/library/items/' + id + '/watched', { method: 'POST', body: { watched: true } });
        else if (action === 'remove') await api('/library/items/' + id, { method: 'DELETE' });
      } catch (error) {
        failed += 1;
      }
    }
    state.selectedItems = {};
    state.dirty = true;
    state.libraryNeedsReload = true;
    toast(
      failed ? failed + ' of ' + ids.length + ' item(s) failed' : ids.length + ' item(s) updated',
      failed ? 'error' : 'ok');
    renderView();
  }

  async function loadLibraryPage(reset) {
    if (!state.libraryId) { state.libraryItems = []; state.libraryTotal = 0; return; }
    var offset = reset ? 0 : state.libraryOffset;
    var params = ['limit=' + state.libraryLimit, 'offset=' + offset];
    if (state.showHidden) params.push('includeHidden=true');
    if (state.librarySearch.trim()) params.push('search=' + encodeURIComponent(state.librarySearch.trim()));
    if (state.libraryMediaType) params.push('mediaType=' + encodeURIComponent(state.libraryMediaType));
    params.push('category=' + (state.libraryWatchedFilter === 'true' ? 'watched' : 'remaining'));
    if (state.libraryWatchedFilter === 'false') params.push('watched=false');
    if (state.libraryGenre.trim()) params.push('genre=' + encodeURIComponent(state.libraryGenre.trim()));
    if (state.libraryYearMin) params.push('yearMin=' + encodeURIComponent(state.libraryYearMin));
    if (state.libraryYearMax) params.push('yearMax=' + encodeURIComponent(state.libraryYearMax));
    if (state.librarySort && state.librarySort !== 'added_desc') params.push('sort=' + encodeURIComponent(state.librarySort));
    var query = '?' + params.join('&');
    var page = await api('/libraries/' + state.libraryId + '/items' + query);
    state.libraryItems = reset ? page.items : state.libraryItems.concat(page.items);
    state.libraryTotal = page.total;
    state.libraryOffset = state.libraryItems.length;
    if (reset) {
      var index = {};
      page.items.forEach(function (item) { index[item.mediaType + ':' + item.tmdbId] = item; });
      state.index = index;
    }
  }

  async function viewLibrary(root) {
    await loadLibraries();
    if (state.libraryNeedsReload || !state.libraryItems.length) {
      await loadLibraryPage(true);
      state.libraryNeedsReload = false;
    }

    var librarySelect = el('select', {
      style: 'width:auto;min-width:170px',
      onchange: async function (event) {
        state.libraryId = event.target.value;
        state.libraryItems = [];
        state.libraryOffset = 0;
        state.librarySearch = '';
        state.selectedItems = {};
        state.libraryNeedsReload = true;
        renderView();
      }
    }, state.libraries.map(function (library) {
      return el('option', { value: library.id, selected: library.id === state.libraryId }, library.name + ' (' + library.itemCount + ')');
    }));

    var searchTimer = null;
    function scheduleReload() {
      state.libraryNeedsReload = true;
      if (searchTimer) clearTimeout(searchTimer);
      searchTimer = setTimeout(function () { renderView(); }, 350);
    }

    var search = el('input', {
      type: 'search',
      placeholder: 'Search this library…',
      value: state.librarySearch,
      oninput: function (event) { state.librarySearch = event.target.value; scheduleReload(); }
    });

    var typeSelect = el('select', {
      style: 'width:auto',
      onchange: function (event) { state.libraryMediaType = event.target.value; state.libraryNeedsReload = true; renderView(); }
    },
      el('option', { value: '', selected: state.libraryMediaType === '' }, 'All types'),
      el('option', { value: 'movie', selected: state.libraryMediaType === 'movie' }, 'Movies'),
      el('option', { value: 'series', selected: state.libraryMediaType === 'series' }, 'Series'));

    var watchedSelect = el('select', {
      style: 'width:auto',
      onchange: function (event) { state.libraryWatchedFilter = event.target.value; state.libraryNeedsReload = true; renderView(); }
    },
      el('option', { value: '', selected: state.libraryWatchedFilter === '' }, 'Remaining'),
      el('option', { value: 'true', selected: state.libraryWatchedFilter === 'true' }, 'Watched'),
      el('option', { value: 'false', selected: state.libraryWatchedFilter === 'false' }, 'Not watched'));

    var sortSelect = el('select', {
      style: 'width:auto',
      onchange: function (event) { state.librarySort = event.target.value; state.libraryNeedsReload = true; renderView(); }
    },
      [
        ['added_desc', 'Recently added'],
        ['added_asc', 'Oldest added'],
        ['updated_desc', 'Recently updated'],
        ['title_asc', 'Title A–Z'],
        ['title_desc', 'Title Z–A'],
        ['year_desc', 'Year newest'],
        ['year_asc', 'Year oldest'],
        ['recently_watched', 'Recently watched']
      ].map(function (entry) {
        return el('option', { value: entry[0], selected: state.librarySort === entry[0] }, entry[1]);
      }));

    var genreInput = el('input', {
      type: 'text',
      placeholder: 'Genre…',
      value: state.libraryGenre,
      style: 'width:140px',
      oninput: function (event) { state.libraryGenre = event.target.value; scheduleReload(); }
    });

    var yearMinInput = el('input', {
      type: 'number', min: '1800', max: '3000', placeholder: 'From year',
      value: state.libraryYearMin,
      style: 'width:110px',
      onchange: function (event) { state.libraryYearMin = event.target.value; state.libraryNeedsReload = true; renderView(); }
    });
    var yearMaxInput = el('input', {
      type: 'number', min: '1800', max: '3000', placeholder: 'To year',
      value: state.libraryYearMax,
      style: 'width:110px',
      onchange: function (event) { state.libraryYearMax = event.target.value; state.libraryNeedsReload = true; renderView(); }
    });

    var gridHost = el('div');

    function hasActiveFilters() {
      return !!(
        state.librarySearch.trim() || state.libraryMediaType || state.libraryWatchedFilter ||
        state.libraryGenre.trim() || state.libraryYearMin || state.libraryYearMax
      );
    }

    function renderGrid() {
      gridHost.replaceChildren();
      var items = state.libraryItems;
      if (!items.length) {
        gridHost.append(emptyBox(
          hasActiveFilters() ? 'No matches' : 'This library is empty',
          hasActiveFilters() ? 'Try different filters.' : 'Add a title, or import a Stremio export from the Import tab.'));
        return;
      }
      var grid = el('div', { class: 'grid' });
      items.forEach(function (item) { grid.append(posterCard(item)); });
      gridHost.append(grid);
      if (state.libraryOffset < state.libraryTotal) {
        gridHost.append(el('div', { style: 'margin-top:22px;text-align:center' },
          el('button', {
            class: 'btn', type: 'button', onclick: async function (event) {
              event.target.disabled = true;
              await loadLibraryPage(false);
              renderView();
            }
          }, 'Load more (' + state.libraryOffset + ' of ' + state.libraryTotal + ')')));
      }
    }

    var addButton = el('button', {
      class: 'btn primary', type: 'button', onclick: openAddItem
    }, '+ Add title');
    var libraryButton = el('button', {
      class: 'btn', type: 'button', onclick: openCreateLibrary
    }, 'New library');

    if (state.libraries.length) setTopActions([addButton]);

    root.replaceChildren();

    if (!state.libraries.length) {
      root.append(emptyBox('No libraries', 'A library is created automatically with every profile.'));
      return;
    }

    root.append(el('div', { class: 'view-head' },
      el('div', null,
        el('h1', { text: 'Library' }),
        el('p', { text: state.libraryTotal + ' title' + (state.libraryTotal === 1 ? '' : 's') + ' in ' + (state.libraries.filter(function (library) { return library.id === state.libraryId; })[0] || {}).name })),
      el('div', { class: 'toolbar' }, libraryButton, librarySelect)));

    root.append(el('div', { class: 'toolbar', style: 'margin-bottom:10px' },
      el('div', { class: 'grow' }, search),
      el('label', { class: 'check' },
        el('input', {
          type: 'checkbox',
          checked: state.showHidden,
          onchange: async function (event) {
            state.showHidden = event.target.checked;
            state.libraryOffset = 0;
            state.libraryNeedsReload = true;
            renderView();
          }
        }),
        'Show hidden')));

    root.append(el('div', { class: 'toolbar', style: 'margin-bottom:18px' },
      typeSelect, watchedSelect, sortSelect, genreInput, yearMinInput, yearMaxInput));

    root.append(el('div', { id: 'bulk-bar', class: 'bulk-bar hidden' }));
    renderBulkBar();

    root.append(gridHost);
    renderGrid();
  }

  function posterCard(item) {
    var poster = item.poster
      ? el('img', { src: item.poster, alt: '', loading: 'lazy' })
      : el('div', { class: 'poster-fallback', text: initials(item.title) });

    var badges = [];
    if (item.state.completed ?? item.state.watched) badges.push(el('span', { class: 'badge ok' }, 'Watched'));
    else if (item.state.progress) badges.push(el('span', { class: 'badge prog' }, Math.round(item.state.progress * 100) + '%'));
    if (item.state.hidden) badges.push(el('span', { class: 'badge' }, 'Hidden'));

    var cardButton = el('button', {
      class: 'card', type: 'button', onclick: function () { openItem(item.id); }
    },
      el('div', { class: 'poster' }, poster, badges.length ? el('div', { class: 'badges' }, badges) : null),
      el('div', { class: 'card-title', text: item.title }),
      el('div', { class: 'card-sub', text: (item.year ? item.year + ' · ' : '') + (item.mediaType === 'movie' ? 'Movie' : 'Series') }));

    if (state.view !== 'library') return cardButton;

    var checkbox = el('label', { class: 'card-check', title: 'Select for bulk actions' },
      el('input', {
        type: 'checkbox',
        checked: !!state.selectedItems[item.id],
        onclick: function (event) { event.stopPropagation(); },
        onchange: function (event) {
          if (event.target.checked) state.selectedItems[item.id] = true;
          else delete state.selectedItems[item.id];
          renderBulkBar();
        }
      }));
    return el('div', { class: 'card-wrap' }, cardButton, checkbox);
  }

  // ------------------------------------------------------------------- item

  // Cast row with headshots (TMDB profile images), initials fallback.
  function castSection(details) {
    if (!details || !details.cast || !details.cast.length) return null;
    var cards = details.cast.slice(0, 10).map(function (person) {
      var photo = person.profile
        ? el('img', {
            src: person.profile,
            alt: '',
            loading: 'lazy',
            onerror: function (e) {
              var host = e.currentTarget.parentNode;
              host.textContent = initials(person.name);
            }
          })
        : initials(person.name);
      return el('div', { class: 'cast-card' },
        el('div', { class: 'cast-photo' }, photo),
        el('div', { class: 'cast-name', text: person.name }),
        person.character ? el('div', { class: 'cast-char', text: person.character }) : null);
    });
    return el('div', { style: 'margin-bottom:20px' },
      el('div', { class: 'section-head', style: 'margin-bottom:10px' }, el('h2', { text: 'Cast' })),
      el('div', { class: 'cast-row' }, cards));
  }

  // TMDB-enriched facts for the item modal (rating, runtime, cast, …).
  // Returns null when TMDB metadata is not configured / unavailable, so the
  // modal simply keeps showing the imported Stremio data.
  function metadataFactsSection(item, details) {
    if (!details) return null;
    var seasonCount = details.seasons && details.seasons.length
      ? details.seasons.filter(function (s) { return s.seasonNumber !== 0; }).length
      : 0;
    var episodeTotal = details.seasons
      ? details.seasons.reduce(function (total, s) { return total + (s.episodeCount || 0); }, 0)
      : 0;
    var rows = [
      ['Rating', details.voteAverage ? '★ ' + details.voteAverage.toFixed(1) + ' / 10' : null],
      ['Runtime', details.runtimeMinutes ? formatMinutes(details.runtimeMinutes) + (item.mediaType === 'series' ? ' per episode' : '') : null],
      ['Seasons', item.mediaType === 'series' && seasonCount ? seasonCount + ' season' + (seasonCount === 1 ? '' : 's') + (episodeTotal ? ' · ' + episodeTotal + ' episodes' : '') : null],
      ['Country', details.countries && details.countries.length ? details.countries.join(', ') : null],
      [item.mediaType === 'movie' ? 'Director' : 'Created by', details.directors && details.directors.length ? details.directors.join(', ') : null],
      ['Status', details.status || null],
      ['Tagline', details.tagline ? '“' + details.tagline + '”' : null]
    ].filter(function (row) { return row[1]; });
    if (!rows.length) return null;
    var nodes = [];
    rows.forEach(function (row) {
      nodes.push(el('dt', { text: row[0] }));
      nodes.push(el('dd', { text: row[1] }));
    });
    return el('div', { class: 'facts' },
      el('div', { class: 'section-head', style: 'margin-bottom:8px' }, el('h2', { text: 'Details' })),
      el('dl', { class: 'kv' }, nodes));
  }

  // Full season/episode browser for series: the TMDB episode catalogue for
  // one season at a time (fetched lazily when a season is opened), merged
  // with the viewer's per-episode history targets. Clicking an episode
  // fills the season/episode inputs above.
  function seasonBrowserSection(item, details, history, onPickEpisode) {
    var targets = history && history.targets ? history.targets : [];
    var byEpisode = {};
    var watchedBySeason = {};
    targets.forEach(function (target) {
      if (target.season === null || target.season === undefined || target.episode === null || target.episode === undefined) return;
      byEpisode[target.season + ':' + target.episode] = target;
      if (target.watched) watchedBySeason[target.season] = (watchedBySeason[target.season] || 0) + 1;
    });

    var seasons = (details.seasons || [])
      .filter(function (season) { return season.episodeCount === null || season.episodeCount === undefined || season.episodeCount > 0; })
      .slice()
      .sort(function (a, b) { return a.seasonNumber - b.seasonNumber; });
    if (!seasons.length) return episodeHistorySection(history);

    var loaders = {};
    var sectionNodes = seasons.map(function (season) {
      var seasonNumber = season.seasonNumber;
      var body = el('div', { class: 'season-body hidden' },
        el('div', { class: 'loading', text: 'Loading episodes…' }));
      var loaded = false;
      async function loadSeason() {
        if (loaded) return;
        loaded = true;
        try {
          var result = await api('/metadata/series/' + encodeURIComponent(item.tmdbId) + '/seasons/' + seasonNumber);
          var episodes = (result.season && result.season.episodes) || [];
          body.replaceChildren();
          if (!episodes.length) {
            body.append(el('div', { class: 'meta muted', text: 'No episodes listed for this season.' }));
            return;
          }
          episodes.slice().sort(function (a, b) { return a.episodeNumber - b.episodeNumber; }).forEach(function (episode) {
            var hist = byEpisode[seasonNumber + ':' + episode.episodeNumber] || null;
            var metaParts = [
              episode.airDate ? formatDate(episode.airDate) : null,
              episode.runtimeMinutes ? formatMinutes(episode.runtimeMinutes) : null,
              episode.voteAverage ? '★ ' + Number(episode.voteAverage).toFixed(1) : null,
              hist ? (hist.watched ? 'Watched' : hist.inProgress ? 'In progress' : hist.eventType) : null,
              hist ? 'Plays ' + hist.plays : null,
              hist && hist.lastWatchedAt ? formatDate(hist.lastWatchedAt) : null
            ].filter(Boolean);
            var badge = hist && hist.watched
              ? el('span', { class: 'badge ok' }, 'Watched')
              : hist && hist.inProgress && hist.progress !== null && hist.progress !== undefined
                ? el('span', { class: 'badge prog' }, Math.round(hist.progress * 100) + '%')
                : null;
            body.append(el('div', {
              class: 'list-item ep-row',
              title: 'Use this episode in the fields above',
              onclick: function () { onPickEpisode(seasonNumber, episode.episodeNumber); }
            },
              el('div', { class: 'ep-thumb' },
                episode.still
                  ? el('img', { src: episode.still, alt: '', loading: 'lazy', onerror: function (e) { e.currentTarget.remove(); } })
                  : 'E' + episode.episodeNumber),
              el('div', { class: 'grow' },
                el('div', { class: 'name', text: 'E' + episode.episodeNumber + '. ' + (episode.name || ('Episode ' + episode.episodeNumber)) }),
                el('div', { class: 'note', text: metaParts.join(' · ') }),
                episode.overview ? el('div', { class: 'note ep-overview', text: episode.overview }) : null,
                hist && hist.inProgress && hist.progress
                  ? el('div', { class: 'progress' }, el('span', { style: 'width:' + Math.round(hist.progress * 100) + '%' }))
                  : null),
              button('▶ Play',event=>{event.stopPropagation();playMedia(item,seasonNumber,episode.episodeNumber)}),badge));
          });
        } catch (error) {
          body.replaceChildren(el('div', { class: 'meta', text: 'Could not load episodes: ' + error.message }));
        }
      }
      loaders[seasonNumber] = loadSeason;

      var seasonLabel = seasonNumber === 0 ? 'Specials' : 'Season ' + seasonNumber;
      var seasonSub = (season.episodeCount ? watchedBySeason[seasonNumber] || 0 : 0) + (season.episodeCount ? ' of ' + season.episodeCount + ' watched' : ' episodes');
      var headButton = el('button', {
        class: 'season-head-btn',
        type: 'button',
        onclick: function () {
          var isHidden = body.classList.toggle('hidden');
          if (!isHidden) loadSeason();
        }
      },
        el('span', null, seasonLabel + (season.name && season.name !== seasonLabel ? ' — ' + season.name : '')),
        el('span', { class: 'sub' }, seasonSub));
      return el('div', { class: 'season' }, headButton, body);
    });

    var totalWatched = targets.filter(function (t) { return t.watched; }).length;
    var section = el('div', { style: 'margin-bottom:20px' },
      el('div', { class: 'section-head' },
        el('h2', { text: 'Episodes' }),
        el('span', { class: 'sub', text: totalWatched + ' episode' + (totalWatched === 1 ? '' : 's') + ' watched' })),
      el('div', { class: 'meta muted', style: 'font-size:12px;margin-bottom:12px', text: 'Click an episode to fill the season/episode fields above.' }),
      sectionNodes);

    // Open (and load) the first season that has any history, else season 1.
    var defaultSeason = null;
    for (var i = 0; i < seasons.length; i += 1) {
      if (watchedBySeason[seasons[i].seasonNumber] || byEpisode[seasons[i].seasonNumber + ':undefined']) { defaultSeason = seasons[i].seasonNumber; break; }
    }
    if (defaultSeason === null) {
      var withHistory = targets.filter(function (t) { return t.season !== null && t.season !== undefined; })[0];
      defaultSeason = withHistory ? withHistory.season : seasons[0].seasonNumber;
    }
    var defaultNode = section.querySelectorAll('.season')[seasons.findIndex(function (s) { return s.seasonNumber === defaultSeason; })];
    if (defaultNode) {
      defaultNode.querySelector('.season-body').classList.remove('hidden');
      loaders[defaultSeason]();
    }
    return section;
  }

  // Grouped per-season episode history for the item modal, from
  // GET /history/:mediaType/:tmdbId targets. Numbers and viewing state
  // only: episode titles are catalogue metadata, not history.
  function episodeHistorySection(history) {
    var targets = history && history.targets ? history.targets : [];
    var heading = el('div', { class: 'section-head', style: 'margin-bottom:8px' },
      el('h2', { text: 'Episodes' }),
      targets.length ? el('span', { class: 'sub', text: targets.filter(function (t) { return t.watched; }).length + ' of ' + targets.length + ' watched' }) : null);
    if (!targets.length) {
      return el('div', { style: 'margin-bottom:20px' }, heading,
        el('div', { class: 'meta muted', text: 'No episode history yet. Episodes you watch or mark watched will appear here grouped by season.' }));
    }

    var groups = {};
    var order = [];
    targets.forEach(function (target) {
      var key = target.season === null || target.season === undefined ? 'series' : 's' + target.season;
      if (!groups[key]) {
        groups[key] = { season: target.season === undefined ? null : target.season, episodes: [] };
        order.push(key);
      }
      groups[key].episodes.push(target);
    });
    order.sort(function (a, b) {
      var seasonA = groups[a].season;
      var seasonB = groups[b].season;
      if (seasonA === null && seasonB === null) return 0;
      if (seasonA === null) return -1;
      if (seasonB === null) return 1;
      return seasonA - seasonB;
    });

    var sections = order.map(function (key) {
      var group = groups[key];
      group.episodes.sort(function (a, b) {
        var episodeA = a.episode === null || a.episode === undefined ? -1 : a.episode;
        var episodeB = b.episode === null || b.episode === undefined ? -1 : b.episode;
        return episodeA - episodeB;
      });
      var watchedInGroup = group.episodes.filter(function (t) { return t.watched; }).length;
      var rows = group.episodes.map(function (target) {
        var hasEpisode = target.episode !== null && target.episode !== undefined;
        var status = target.watched ? 'Watched' : target.inProgress ? 'In progress' : target.eventType;
        var detail = ['Plays ' + target.plays, target.lastWatchedAt ? formatDate(target.lastWatchedAt) : null]
          .filter(Boolean)
          .join(' · ');
        var badge = target.watched
          ? el('span', { class: 'badge ok' }, 'Watched')
          : target.inProgress && target.progress !== null && target.progress !== undefined
            ? el('span', { class: 'badge prog' }, Math.round(target.progress * 100) + '%')
            : null;
        return el('div', { class: 'list-item' },
          el('div', { class: 'pos', text: hasEpisode ? 'E' + target.episode : '—' }),
          el('div', { class: 'grow' },
            el('div', { class: 'name', text: hasEpisode ? 'Episode ' + target.episode : 'Series-level entry' }),
            el('div', { class: 'note', text: status + (detail ? ' · ' + detail : '') }),
            target.inProgress && target.progress
              ? el('div', { class: 'progress' }, el('span', { style: 'width:' + Math.round(target.progress * 100) + '%' }))
              : null),
          badge);
      });
      var seasonLabel = group.season === null ? 'Whole series' : group.season === 0 ? 'Specials (Season 0)' : 'Season ' + group.season;
      return el('div', { style: 'margin-bottom:16px' },
        el('div', { class: 'section-head', style: 'margin-bottom:8px' },
          el('h2', { text: seasonLabel }),
          el('span', { class: 'sub', text: watchedInGroup + ' of ' + group.episodes.length + ' watched' })),
        el('div', { class: 'list-items' }, rows));
    });

    return el('div', { style: 'margin-bottom:20px' }, heading, sections);
  }

  async function openItem(itemId) {
    var item = (await api('/library/items/' + itemId)).item;
    var ratingPath = '/ratings/' + item.mediaType + '/' + encodeURIComponent(item.tmdbId);
    var favoritePath = '/favorites/' + item.mediaType + '/' + encodeURIComponent(item.tmdbId);
    var results = await Promise.all([
      api(ratingPath).catch(function () { return { rating: null }; }),
      api(favoritePath).catch(function () { return { favorite: false }; }),
      item.mediaType === 'series'
        ? api('/history/series/' + encodeURIComponent(item.tmdbId)).catch(function () { return null; })
        : Promise.resolve(null),
      api('/metadata/' + item.mediaType + '/' + encodeURIComponent(item.tmdbId))
        .then(function (result) { return result.details || null; })
        .catch(function () { return null; })
    ]);
    var currentRating = results[0] ? results[0].rating : null;
    var isFavorite = Boolean(results[1] ? results[1].favorite : false);
    var mediaHistory = results[2] || null;
    var metaDetails = results[3] || null;

    var posterUrl = item.poster || (metaDetails && metaDetails.poster) || null;
    var posterNode = posterUrl
      ? el('div', { class: 'poster' }, el('img', { src: posterUrl, alt: '' }))
      : el('div', { class: 'poster' }, el('div', { class: 'poster-fallback', text: initials(item.title) }));

    var backdropUrl = (metaDetails && metaDetails.backdrop) || item.background || null;
    var backdropNode = backdropUrl
      ? el('div', { class: 'backdrop' },
          el('img', { src: backdropUrl, alt: '', onerror: function (e) { e.currentTarget.parentNode.hidden = true; } }))
      : null;
    var imdbId = (metaDetails && metaDetails.externalIds && metaDetails.externalIds.imdb_id) ||
      (item.externalIds && item.externalIds.imdb) || null;
    var tmdbLabelId = metaDetails && metaDetails.tmdbId ? metaDetails.tmdbId : item.tmdbId;

    var seasonInput = el('input', { type: 'number', min: '0', placeholder: '—' });
    var episodeInput = el('input', { type: 'number', min: '0', placeholder: '—' });

    if(item.mediaType==='series'){seasonInput.value=mediaHistory?.targets?.[0]?.season??1;episodeInput.value=mediaHistory?.targets?.[0]?.episode??1}
    var ratingInput = el('input', { type: 'number', min: '0.5', max: '10', step: '0.5', value: currentRating ? String(currentRating.rating) : '' });
    var noteInput = el('textarea', { placeholder: 'Private note about this title…' });
    noteInput.value = item.state.note || '';

    var watchedButton = el('button', {
      class: 'btn small ' + ((item.state.completed ?? item.state.watched) ? 'active' : ''),
      type: 'button',
      onclick: async function () {
        try {
          var season = seasonInput.value === '' ? undefined : Number(seasonInput.value);
          var episode = episodeInput.value === '' ? undefined : Number(episodeInput.value);
          var body = { watched: !(item.state.completed ?? item.state.watched) };
          if (season !== undefined) body.season = season;
          if (episode !== undefined) body.episode = episode;
          await api('/library/items/' + item.id + '/watched', { method: 'POST', body: body });
          toast(body.watched ? 'Marked watched' : 'Marked unwatched', 'ok');
          state.dirty = true;
          closeModal();
          openItem(item.id);
        } catch (error) { toast(error.message, 'error'); }
      }
    }, (item.state.completed ?? item.state.watched) ? 'Mark unwatched' : 'Mark watched');

    var hideButton = el('button', {
      class: 'btn small ' + (item.state.hidden ? 'active' : ''),
      type: 'button',
      onclick: async function () {
        try {
          await api('/library/items/' + item.id + '/state', { method: 'PATCH', body: { hidden: !item.state.hidden } });
          state.dirty = true;
          closeModal();
          openItem(item.id);
        } catch (error) { toast(error.message, 'error'); }
      }
    }, item.state.hidden ? 'Unhide' : 'Hide');

    var favoriteButton = el('button', {
      class: 'btn small ' + (isFavorite ? 'active' : ''),
      type: 'button',
      onclick: async function () {
        try {
          if (isFavorite) await api(favoritePath, { method: 'DELETE' });
          else await api('/favorites', { method: 'PUT', body: { mediaType: item.mediaType, tmdbId: item.tmdbId } });
          toast(isFavorite ? 'Removed from favorites' : 'Added to favorites', 'ok');
          state.dirty = true;
          closeModal();
          openItem(item.id);
        } catch (error) { toast(error.message, 'error'); }
      }
    }, isFavorite ? '★ Favorited' : '☆ Favorite');

    // Personal ratings from the console are whole-title only. Season/episode
    // fields scope Mark watched; TMDB scores are display-only (header,
    // Details facts, and per-episode rows). The API still accepts
    // episode ratings from clients/imports.
    var saveRating = el('button', {
      class: 'btn small primary', type: 'button', onclick: async function () {
        var value = Number(ratingInput.value);
        if (!ratingInput.value || !isFinite(value) || value < 0.5 || value > 10) { toast('Rating must be between 0.5 and 10', 'error'); return; }
        try {
          await api('/ratings', {
            method: 'PUT',
            body: {
              mediaType: item.mediaType,
              tmdbId: item.tmdbId,
              season: null,
              episode: null,
              rating: value
            }
          });
          toast('Rating saved', 'ok');
          state.dirty = true;
          closeModal();
          openItem(item.id);
        } catch (error) { toast(error.message, 'error'); }
      }
    }, 'Save rating');

    var clearRating = el('button', {
      class: 'btn small ghost', type: 'button', onclick: async function () {
        try {
          await api(ratingPath, { method: 'DELETE' });
          toast('Rating removed', 'ok');
          state.dirty = true;
          closeModal();
          openItem(item.id);
        } catch (error) { toast(error.message, 'error'); }
      }
    }, 'Clear');

    var saveNote = el('button', {
      class: 'btn small', type: 'button', onclick: async function () {
        try {
          await api('/library/items/' + item.id + '/state', {
            method: 'PATCH',
            body: { note: noteInput.value.trim() ? noteInput.value.trim() : null }
          });
          toast('Note saved', 'ok');
          state.dirty = true;
        } catch (error) { toast(error.message, 'error'); }
      }
    }, 'Save note');

    var removeButton = el('button', {
      class: 'btn danger small', type: 'button', onclick: async function () {
        if (!confirm('Remove "' + item.title + '" from this library?')) return;
        try {
          await api('/library/items/' + item.id, { method: 'DELETE' });
          toast('Removed from library', 'ok');
          state.dirty = true;
          closeModal();
        } catch (error) { toast(error.message, 'error'); }
      }
    }, 'Remove from library');

    var content = el('div', null,
      backdropNode,
      el('div', { class: 'modal-head' },
        posterNode,
        el('div', { style: 'flex:1;min-width:0' },
          el('h2', { text: item.title }),
          el('div', { class: 'meta', text: [item.originalTitle, item.year, targetLabel(item.mediaType), metaDetails && metaDetails.voteAverage ? '★ ' + metaDetails.voteAverage.toFixed(1) : null].filter(Boolean).join(' · ') }),
          el('div', { class: 'meta', text: item.genres && item.genres.length ? item.genres.join(', ') : '' }),
          el('div', { class: 'meta', text: 'TMDB ' + tmdbLabelId + (imdbId ? ' · IMDb ' + imdbId : '') }),
          (item.overview || (metaDetails && metaDetails.overview))
            ? el('p', { class: 'overview', text: item.overview || metaDetails.overview })
            : null),
        el('button', { class: 'btn ghost small modal-close', type: 'button', onclick: closeModal }, '✕')),
      el('div', { class: 'modal-body' },
        el('div', { class: 'toolbar', style: 'margin-bottom:18px' }, button('▶ Play',()=>playMedia(item,seasonInput.value?+seasonInput.value:undefined,episodeInput.value?+episodeInput.value:undefined)), watchedButton, hideButton, favoriteButton),
        el('div', { class: 'field-row' },
          item.mediaType === 'series' ? el('div', { class: 'field' }, el('label', { text: 'Season' }), seasonInput) : null,
          item.mediaType === 'series' ? el('div', { class: 'field' }, el('label', { text: 'Episode' }), episodeInput) : null,
          el('div', { class: 'field' }, el('label', { text: 'Your rating (0.5–10)' }), ratingInput)),
        el('div', { class: 'toolbar', style: 'margin-bottom:20px' }, saveRating, clearRating),
        item.state.lastWatchedAt
          ? el('div', { class: 'meta', style: 'color:var(--muted);font-size:13px;margin-bottom:16px', text: 'Last watched ' + formatDateTime(item.state.lastWatchedAt) + (item.state.progress ? ' · ' + Math.round(item.state.progress * 100) + '%' : '') })
          : null,
        metadataFactsSection(item, metaDetails),
        castSection(metaDetails),
        item.mediaType === 'series'
          ? (metaDetails && metaDetails.seasons && metaDetails.seasons.length
              ? seasonBrowserSection(item, metaDetails, mediaHistory, function (season, episode) {
                  seasonInput.value = String(season);
                  episodeInput.value = String(episode);
                  toast('Season ' + season + ' Episode ' + episode + ' selected', 'ok');
                })
              : episodeHistorySection(mediaHistory))
          : null,
        el('div', { class: 'field' }, el('label', { text: 'Note' }), noteInput),
        el('div', { class: 'toolbar' }, saveNote)),
      el('div', { class: 'modal-foot' }, removeButton,
        el('button', { class: 'btn ghost', type: 'button', onclick: closeModal }, 'Done')));

    openModal(content);
  }

  // --------------------------------------------------------------- add title

  async function openAddItem() {
    if (!state.metadataEnabled) {
      try { state.metadataEnabled = (await api('/metadata/status')).enabled; } catch (error) { state.metadataEnabled = false; }
    }

    var typeSelect = el('select', null,
      el('option', { value: 'movie' }, 'Movie'),
      el('option', { value: 'series' }, 'Series'));
    var tmdbInput = el('input', { type: 'text', placeholder: 'e.g. 603' });
    var titleInput = el('input', { type: 'text', placeholder: 'The Matrix' });
    var yearInput = el('input', { type: 'number', min: '1800', max: '3000', placeholder: '1999' });
    var posterInput = el('input', { type: 'text', placeholder: 'https://…' });
    var overviewInput = el('textarea', { placeholder: 'Optional synopsis' });
    var message = el('div', { class: 'meta', style: 'color:var(--muted);font-size:12.5px' });

    async function addFrom(values) {
      if (!state.libraryId) { toast('No library selected', 'error'); return; }
      try {
        await api('/libraries/' + state.libraryId + '/items', { method: 'POST', body: values });
        toast('Added "' + values.title + '"', 'ok');
        state.dirty = true;
        closeModal();
        state.libraryOffset = 0;
      } catch (error) { toast(error.message, 'error'); }
    }

    var manualForm = el('form', null,
      el('div', { class: 'field-row' },
        el('div', { class: 'field' }, el('label', { text: 'Type' }), typeSelect),
        el('div', { class: 'field' }, el('label', { text: 'TMDB id' }), tmdbInput),
        el('div', { class: 'field' }, el('label', { text: 'Year' }), yearInput)),
      el('div', { class: 'field' }, el('label', { text: 'Title' }), titleInput),
      el('div', { class: 'field' }, el('label', { text: 'Poster URL' }), posterInput),
      el('div', { class: 'field' }, el('label', { text: 'Overview' }), overviewInput),
      el('button', { class: 'btn primary', type: 'submit' }, 'Add to library'));
    manualForm.addEventListener('submit', function (event) {
      event.preventDefault();
      var values = {
        mediaType: typeSelect.value,
        tmdbId: tmdbInput.value.trim(),
        title: titleInput.value.trim()
      };
      if (!values.tmdbId || !values.title) { toast('TMDB id and title are required', 'error'); return; }
      if (yearInput.value) values.year = Number(yearInput.value);
      if (posterInput.value.trim()) values.poster = posterInput.value.trim();
      if (overviewInput.value.trim()) values.overview = overviewInput.value.trim();
      addFrom(values);
    });

    var searchQuery = el('input', { type: 'search', placeholder: 'Search TMDB…' });
    var searchType = el('select', null,
      el('option', { value: 'multi' }, 'Everything'),
      el('option', { value: 'movie' }, 'Movies'),
      el('option', { value: 'series' }, 'Series'));
    var searchResults = el('div', { class: 'list-items', style: 'margin-top:14px' });

    var searchForm = el('form', { class: 'row' },
      el('div', { class: 'grow', style: 'flex:1' }, searchQuery),
      searchType,
      el('button', { class: 'btn', type: 'submit' }, 'Search'));
    searchForm.addEventListener('submit', async function (event) {
      event.preventDefault();
      if (!searchQuery.value.trim()) return;
      searchResults.replaceChildren(el('div', { class: 'loading', text: 'Searching…' }));
      try {
        var result = await api('/metadata/search?query=' + encodeURIComponent(searchQuery.value.trim()) + '&type=' + searchType.value);
        searchResults.replaceChildren();
        if (!result.results.length) {
          searchResults.append(el('div', { class: 'meta muted', text: 'No results.' }));
          return;
        }
        result.results.forEach(function (entry) {
          searchResults.append(el('div', { class: 'list-item' },
            el('div', { class: 'thumb', style: 'width:38px;height:56px' }, entry.poster ? el('img', { src: entry.poster, alt: '' }) : initials(entry.title)),
            el('div', { class: 'grow' },
              el('div', { class: 'name', text: entry.title }),
              el('div', { class: 'note', text: [entry.year, entry.mediaType, entry.voteAverage].filter(Boolean).join(' · ') })),
            el('button', {
              class: 'btn small primary', type: 'button', onclick: function () {
                addFrom({
                  mediaType: entry.mediaType,
                  tmdbId: entry.tmdbId,
                  title: entry.title,
                  year: entry.year || undefined,
                  poster: entry.poster || undefined,
                  background: entry.background || undefined,
                  overview: entry.overview || undefined,
                  originalTitle: entry.originalTitle || undefined
                });
              }
            }, 'Add')));
        });
      } catch (error) {
        searchResults.replaceChildren(el('div', { class: 'meta', text: error.message }));
      }
    });

    var body = state.metadataEnabled
      ? el('div', null,
          message,
          searchForm,
          searchResults,
          el('div', { class: 'login-divider' }, 'Or add manually'),
          manualForm)
      : el('div', null,
          el('div', { class: 'banner', text: 'TMDB metadata is not configured on this server, so search is unavailable. Add a title by its TMDB id, or set TMDB_READ_TOKEN.' }),
          manualForm);

    if (state.metadataEnabled) message.textContent = 'Search is proxied through the server; the TMDB key never reaches this page.';
    openModal(el('div', null, modalHeader('Add a title', 'Written to ' + ((state.libraries.filter(function (library) { return library.id === state.libraryId; })[0] || {}).name || 'the library')), el('div', { class: 'modal-body' }, body)));
  }

  // ------------------------------------------------------------ create library

  function openCreateLibrary() {
    var nameInput = el('input', { type: 'text', placeholder: 'Kids, Documentaries, …' });
    var kindSelect = el('select', null,
      el('option', { value: 'mixed' }, 'Mixed'),
      el('option', { value: 'movie' }, 'Movies'),
      el('option', { value: 'series' }, 'Series'));
    var form = el('form', null,
      el('div', { class: 'field' }, el('label', { text: 'Name' }), nameInput),
      el('div', { class: 'field' }, el('label', { text: 'Kind' }), kindSelect),
      el('button', { class: 'btn primary', type: 'submit' }, 'Create library'));
    form.addEventListener('submit', async function (event) {
      event.preventDefault();
      if (!nameInput.value.trim()) { toast('Name is required', 'error'); return; }
      try {
        var created = await api('/libraries', { method: 'POST', body: { name: nameInput.value.trim(), kind: kindSelect.value } });
        state.libraryId = created.library.id;
        state.libraryItems = [];
        state.libraryOffset = 0;
        state.dirty = true;
        toast('Library created', 'ok');
        closeModal();
      } catch (error) { toast(error.message, 'error'); }
    });
    openModal(el('div', null, modalHeader('New library', 'Libraries keep titles separate'), el('div', { class: 'modal-body' }, form)));
  }

  // ----------------------------------------------------------------- history

  async function viewHistory(root) {
    await loadLibraries();
    await ensureIndex();
    var results = await Promise.all([
      api('/history?limit=50'),
      api('/history/continue-watching?limit=25'),
      api('/history/stats?days=30')
    ]);
    state.history = results[0].items;
    state.historyTotal = results[0].total;
    state.continueWatching = results[1].items;
    state.stats = results[2];

    root.replaceChildren(
      el('div', { class: 'view-head' },
        el('div', null, el('h1', { text: 'History' }), el('p', { text: 'Derived from the append-only viewing events for this profile.' }))));

    var totals = state.stats.totals;
    root.append(el('div', { class: 'stats' },
      statCard('Watched titles', totals.watchedTargets, 'in the last 30 days'),
      statCard('In progress', totals.inProgressTargets, 'resumable'),
      statCard('Watch time', formatMinutes(totals.watchedMinutes), 'completed playback'),
      statCard('Events', totals.events, 'recorded')));

    root.append(el('div', { class: 'section' },
      el('div', { class: 'section-head' }, el('h2', { text: 'Activity' }), el('span', { class: 'sub', text: 'last 30 days' })),
      activityChart(state.stats.activity)));

    root.append(el('div', { class: 'section' },
      el('div', { class: 'section-head' }, el('h2', { text: 'Continue watching' }), el('span', { class: 'sub', text: state.continueWatching.length + ' title(s)' })),
      state.continueWatching.length
        ? el('div', null, state.continueWatching.map(continueRow))
        : emptyBox('Nothing in progress', 'Play something from the client and it will appear here.')));

    var table = el('div', { class: 'table-wrap' },
      el('table', null,
        el('thead', null, el('tr', null,
          el('th', { text: 'Title' }), el('th', { text: 'Target' }), el('th', { text: 'State' }),
          el('th', { class: 'num', text: 'Plays' }), el('th', { text: 'Last watched' }))),
        el('tbody', null, state.history.length ? state.history.map(function (entry) {
          return el('tr', null,
            el('td', null, el('button', { class: 'title-link', type: 'button', onclick: function () { openItemFor(entry.mediaType, entry.tmdbId); } }, displayTitle(entry.mediaType, entry.tmdbId))),
            el('td', { class: 'muted', text: targetLabel(entry.mediaType, entry.season, entry.episode) }),
            el('td', { text: entry.watched ? 'Watched' : entry.inProgress ? Math.round((entry.progress || 0) * 100) + '%' : entry.eventType }),
            el('td', { class: 'num', text: entry.plays }),
            el('td', { class: 'muted', text: formatDateTime(entry.lastWatchedAt) }));
        }) : [el('tr', null, el('td', { colspan: '5', class: 'muted', text: 'No viewing events yet.' }))])));

    root.append(el('div', { class: 'section' },
      el('div', { class: 'section-head' },
        el('h2', { text: 'Recent events' }),
        el('span', { class: 'sub', text: state.historyTotal + ' target(s)' })),
      table));
  }

  function statCard(label, value, note) {
    return el('div', { class: 'stat' },
      el('div', { class: 'label', text: label }),
      el('div', { class: 'value', text: String(value) }),
      el('div', { class: 'note', text: note }));
  }

  function activityChart(activity) {
    if (!activity || !activity.length) return el('div', { class: 'activity' }, el('div', { class: 'activity-empty', text: 'No activity in this window.' }));
    var max = Math.max.apply(null, activity.map(function (day) { return day.events; }));
    return el('div', { class: 'activity' }, activity.map(function (day) {
      var height = max ? Math.max(6, Math.round((day.events / max) * 100)) : 6;
      return el('div', { class: 'bar', style: 'height:' + height + '%', title: day.day + ': ' + day.events + ' event(s)' });
    }));
  }

  function continueRow(entry) {
    var poster = displayPoster(entry.mediaType, entry.tmdbId);
    var percent = Math.round((entry.progress || 0) * 100);
    return el('div', { class: 'watch-row' },
      el('div', { class: 'thumb' }, poster ? el('img', { src: poster, alt: '' }) : initials(displayTitle(entry.mediaType, entry.tmdbId))),
      el('div', { class: 'grow' },
        el('div', { class: 'name', text: displayTitle(entry.mediaType, entry.tmdbId) }),
        el('div', { class: 'meta', text: targetLabel(entry.mediaType, entry.season, entry.episode) + ' · ' + percent + '% · ' + formatDateTime(entry.lastWatchedAt) }),
        el('div', { class: 'progress' }, el('span', { style: 'width:' + percent + '%' }))),
      el('button', {
        class: 'btn small ghost', type: 'button', onclick: async function (event) {
          event.target.disabled = true;
          try {
            await api('/library/dismissals', {
              method: 'POST',
              body: { mediaType: entry.mediaType, tmdbId: entry.tmdbId, season: entry.season, episode: entry.episode, dismissed: true }
            });
            toast('Removed from continue watching', 'ok');
            renderView();
          } catch (error) { toast(error.message, 'error'); event.target.disabled = false; }
        }
      }, 'Dismiss'));
  }

  async function openItemFor(mediaType, tmdbId) {
    try {
      await ensureIndex();
      var item = indexFor(mediaType, tmdbId);
      if (item) { openItem(item.id); return; }
      toast('That title is not in this library', 'error');
    } catch (error) { toast(error.message, 'error'); }
  }

  // ------------------------------------------------------------------- lists

  async function viewLists(root) {
    state.lists = (await api('/lists')).lists;
    if (state.activeList) {
      try {
        state.activeList = (await api('/lists/' + state.activeList.id)).list;
      } catch (error) {
        state.activeList = null;
      }
    }
    if (!state.activeList && state.lists.length) {
      state.activeList = (await api('/lists/' + state.lists[0].id)).list;
    }

    var navList = el('div', { class: 'list-nav' },
      state.lists.map(function (list) {
        return el('button', {
          class: list.id === (state.activeList && state.activeList.id) ? 'active' : '',
          type: 'button',
          onclick: async function () {
            state.activeList = (await api('/lists/' + list.id)).list;
            renderView();
          }
        }, el('span', null, list.name + (list.isSystem ? ' ·' : '')), el('span', { class: 'count', text: list.itemCount }));
      }));

    var nameInput = el('input', { type: 'text', placeholder: 'New list name' });
    var createForm = el('form', { class: 'row', style: 'margin-top:14px' },
      el('div', { style: 'flex:1' }, nameInput),
      el('button', { class: 'btn small', type: 'submit' }, 'Create'));
    createForm.addEventListener('submit', async function (event) {
      event.preventDefault();
      if (!nameInput.value.trim()) return;
      try {
        var created = await api('/lists', { method: 'POST', body: { name: nameInput.value.trim() } });
        state.activeList = created.list;
        toast('List created', 'ok');
        renderView();
      } catch (error) { toast(error.message, 'error'); }
    });

    root.replaceChildren(el('div', { class: 'view-head' },
      el('div', null, el('h1', { text: 'Lists' }), el('p', { text: 'Watchlists and custom collections for this profile.' }))));

    var detail = el('div');
    if (state.activeList) {
      var list = state.activeList;
      detail.append(
        el('div', { class: 'section-head' },
          el('div', null,
            el('h2', { text: list.name }),
            el('div', { class: 'sub', text: (list.description || '') + ' · ' + list.items.length + ' item(s)' })),
          list.isSystem ? el('span', { class: 'badge', text: 'system' }) : el('button', {
            class: 'btn danger small', type: 'button', onclick: async function () {
              if (!confirm('Delete the list "' + list.name + '"?')) return;
              try {
                await api('/lists/' + list.id, { method: 'DELETE' });
                state.activeList = null;
                toast('List deleted', 'ok');
                renderView();
              } catch (error) { toast(error.message, 'error'); }
            }
          }, 'Delete list')));

      if (list.items.length) {
        var container = el('div', { class: 'list-items' });
        list.items.forEach(function (entry, index) {
          container.append(el('div', { class: 'list-item' },
            el('div', { class: 'pos', text: String(index + 1) }),
            el('div', { class: 'grow' },
              el('div', { class: 'name', text: entry.title || displayTitle(entry.mediaType, entry.tmdbId) }),
              el('div', { class: 'note', text: targetLabel(entry.mediaType, entry.season, entry.episode) + ' · TMDB ' + entry.tmdbId + (entry.note ? ' · ' + entry.note : '') })),
            el('button', {
              class: 'btn small ghost', type: 'button', title: 'Move up', disabled: index === 0,
              onclick: async function () {
                try {
                  await api('/lists/' + list.id + '/items/' + entry.mediaType + '/' + encodeURIComponent(entry.tmdbId) + querySuffix(entry), { method: 'PATCH', body: { position: index - 1 } });
                  state.activeList = (await api('/lists/' + list.id)).list;
                  renderView();
                } catch (error) { toast(error.message, 'error'); }
              }
            }, '↑'),
            el('button', {
              class: 'btn danger small', type: 'button',
              onclick: async function () {
                try {
                  await api('/lists/' + list.id + '/items/' + entry.mediaType + '/' + encodeURIComponent(entry.tmdbId) + querySuffix(entry), { method: 'DELETE' });
                  state.activeList = (await api('/lists/' + list.id)).list;
                  toast('Removed from list', 'ok');
                  renderView();
                } catch (error) { toast(error.message, 'error'); }
              }
            }, 'Remove')));
        });
        detail.append(container);
      } else {
        detail.append(emptyBox('Empty list', 'Add a title by TMDB id below.'));
      }

      var typeSelect = el('select', null,
        el('option', { value: 'movie' }, 'Movie'),
        el('option', { value: 'series' }, 'Series'));
      var idInput = el('input', { type: 'text', placeholder: 'TMDB id' });
      var titleInput = el('input', { type: 'text', placeholder: 'Title (optional)' });
      var addForm = el('form', { class: 'row', style: 'margin-top:16px' },
        typeSelect, el('div', { style: 'flex:1;min-width:100px' }, idInput),
        el('div', { style: 'flex:2;min-width:140px' }, titleInput),
        el('button', { class: 'btn small primary', type: 'submit' }, 'Add'));
      addForm.addEventListener('submit', async function (event) {
        event.preventDefault();
        if (!idInput.value.trim()) { toast('TMDB id is required', 'error'); return; }
        try {
          await api('/lists/' + list.id + '/items', {
            method: 'POST',
            body: {
              mediaType: typeSelect.value,
              tmdbId: idInput.value.trim(),
              title: titleInput.value.trim() || null
            }
          });
          state.activeList = (await api('/lists/' + list.id)).list;
          toast('Added to list', 'ok');
          renderView();
        } catch (error) { toast(error.message, 'error'); }
      });
      detail.append(addForm);
    } else {
      detail.append(emptyBox('No lists', 'Create one on the left.'));
    }

    root.append(el('div', { class: 'split' },
      el('div', { class: 'panel panel-pad' }, navList, createForm),
      el('div', { class: 'panel panel-pad' }, detail)));
  }

  function querySuffix(entry) {
    var parts = [];
    if (entry.season !== null && entry.season !== undefined) parts.push('season=' + entry.season);
    if (entry.episode !== null && entry.episode !== undefined) parts.push('episode=' + entry.episode);
    return parts.length ? '?' + parts.join('&') : '';
  }

  // ----------------------------------------------------------------- ratings

  async function viewRatings(root) {
    await loadLibraries();
    await ensureIndex();
    var results = await Promise.all([api('/ratings?limit=200'), api('/favorites?limit=200')]);
    state.ratings = results[0].items;
    state.ratingsTotal = results[0].total;
    state.favorites = results[1].items;
    state.favoritesTotal = results[1].total;

    root.replaceChildren(el('div', { class: 'view-head' },
      el('div', null, el('h1', { text: 'Ratings & favorites' }), el('p', { text: 'Per-title ratings and favorites. Episode ratings keep their season and episode.' }))));

    var ratingsTable = el('div', { class: 'table-wrap' },
      el('table', null,
        el('thead', null, el('tr', null,
          el('th', { text: 'Title' }), el('th', { text: 'Target' }), el('th', { class: 'num', text: 'Rating' }), el('th', { text: 'Rated' }), el('th', null))),
        el('tbody', null, state.ratings.length ? state.ratings.map(function (rating) {
          return el('tr', null,
            el('td', null, el('button', { class: 'title-link', type: 'button', onclick: function () { openItemFor(rating.mediaType, rating.tmdbId); } }, displayTitle(rating.mediaType, rating.tmdbId))),
            el('td', { class: 'muted', text: targetLabel(rating.mediaType, rating.season, rating.episode) }),
            el('td', { class: 'num', text: rating.rating.toFixed(1) }),
            el('td', { class: 'muted', text: formatDate(rating.ratedAt) }),
            el('td', { style: 'text-align:right' }, el('button', {
              class: 'btn danger small', type: 'button', onclick: async function () {
                try {
                  await api('/ratings/' + rating.mediaType + '/' + encodeURIComponent(rating.tmdbId) + querySuffix(rating), { method: 'DELETE' });
                  toast('Rating removed', 'ok');
                  renderView();
                } catch (error) { toast(error.message, 'error'); }
              }
            }, 'Remove')));
        }) : [el('tr', null, el('td', { colspan: '5', class: 'muted', text: 'No ratings yet. Open a title in the library to rate it.' }))])));

    root.append(el('div', { class: 'section' },
      el('div', { class: 'section-head' }, el('h2', { text: 'Ratings' }), el('span', { class: 'sub', text: state.ratingsTotal + ' total' })),
      ratingsTable));

    var favHost = el('div');
    if (state.favorites.length) {
      var grid = el('div', { class: 'grid' });
      state.favorites.forEach(function (favorite) {
        var item = indexFor(favorite.mediaType, favorite.tmdbId);
        grid.append(el('div', { style: 'position:relative' },
          item ? posterCard(item) : el('div', { class: 'card' },
            el('div', { class: 'poster' }, el('div', { class: 'poster-fallback', text: initials(favorite.tmdbId) })),
            el('div', { class: 'card-title', text: favorite.tmdbId })),
          el('button', {
            class: 'btn danger small', type: 'button', style: 'width:100%;margin-top:6px',
            onclick: async function () {
              try {
                await api('/favorites/' + favorite.mediaType + '/' + encodeURIComponent(favorite.tmdbId), { method: 'DELETE' });
                toast('Removed from favorites', 'ok');
                renderView();
              } catch (error) { toast(error.message, 'error'); }
            }
          }, 'Unfavorite')));
      });
      favHost.append(grid);
    } else {
      favHost.append(emptyBox('No favorites', 'Mark a title with ☆ in the library to pin it here.'));
    }

    root.append(el('div', { class: 'section' },
      el('div', { class: 'section-head' }, el('h2', { text: 'Favorites' }), el('span', { class: 'sub', text: state.favoritesTotal + ' total' })),
      favHost));
  }

  // ------------------------------------------------------------------ import

  async function viewImport(root) {
    state.importJobs = (await api('/import/jobs?limit=20')).jobs;
    var fileInput = el('input', { type: 'file', accept: '.json,application/json' });
    var dryRun = el('input', { type: 'checkbox', checked: true });
    var runButton = el('button', { class: 'btn primary', type: 'submit' }, 'Run import');
    var resultHost = el('div');

    var form = el('form', null,
      el('div', { class: 'drop' },
        el('strong', { text: 'Stremio datastore export' }),
        el('div', { style: 'margin:8px 0 14px', text: 'Choose the JSON file the client exports. Nothing leaves this server.' }),
        fileInput),
      el('div', { class: 'toolbar', style: 'margin-top:16px' },
        el('label', { class: 'check' }, dryRun, 'Dry run (report only)'),
        runButton));

    form.addEventListener('submit', async function (event) {
      event.preventDefault();
      var file = fileInput.files && fileInput.files[0];
      if (!file) { toast('Choose an export file first', 'error'); return; }
      runButton.disabled = true;
      runButton.textContent = 'Importing…';
      try {
        var text = await file.text();
        var payload;
        try { payload = JSON.parse(text); } catch (parseError) { throw new Error('That file is not valid JSON'); }
        var result = await api('/import/stremio?dryRun=' + (dryRun.checked ? 'true' : 'false'), { method: 'POST', body: payload });
        state.importResult = result.import;
        renderImportResult(resultHost, result.import);
        state.importJobs = (await api('/import/jobs?limit=20')).jobs;
        toast(result.import.dryRun ? 'Dry run finished' : 'Import finished', 'ok');
        state.dirty = true;
      } catch (error) {
        toast(error.message, 'error');
        resultHost.replaceChildren(errorBox(error));
      } finally {
        runButton.disabled = false;
        runButton.textContent = 'Run import';
      }
    });

    root.replaceChildren(el('div', { class: 'view-head' },
      el('div', null, el('h1', { text: 'Import' }), el('p', { text: 'One-way ingest from a Stremio datastore export. The native API stays authoritative afterwards.' }))));
    root.append(el('div', { class: 'panel panel-pad' }, form));
    root.append(resultHost);
    if (state.importResult) renderImportResult(resultHost, state.importResult);

    root.append(el('div', { class: 'section' },
      el('div', { class: 'section-head' }, el('h2', { text: 'Recent jobs' }), el('span', { class: 'sub', text: state.importJobs.length + ' shown' })),
      state.importJobs.length ? el('div', { class: 'table-wrap' },
        el('table', null,
          el('thead', null, el('tr', null,
            el('th', { text: 'Started' }), el('th', { text: 'Source' }), el('th', { text: 'Status' }),
            el('th', { class: 'num', text: 'Added' }), el('th', { class: 'num', text: 'Events' }), el('th', { class: 'num', text: 'Ratings' }))),
          el('tbody', null, state.importJobs.map(function (job) {
            var stats = job.stats || {};
            return el('tr', null,
              el('td', { class: 'muted', text: formatDateTime(job.createdAt) }),
              el('td', { text: job.source }),
              el('td', { text: job.status + (job.error ? ' — ' + job.error : '') }),
              el('td', { class: 'num', text: stats.itemsAdded === undefined ? '—' : stats.itemsAdded }),
              el('td', { class: 'num', text: stats.eventsImported === undefined ? '—' : stats.eventsImported }),
              el('td', { class: 'num', text: stats.ratingsImported === undefined ? '—' : stats.ratingsImported }));
          })))) : emptyBox('No imports yet', 'Run a dry run above to see what an export contains.')));
  }

  function renderImportResult(host, result) {
    host.replaceChildren();
    var items = [
      ['Titles added', result.itemsAdded],
      ['Titles updated', result.itemsUpdated],
      ['Titles skipped', result.itemsSkipped],
      ['Matched to TMDB', result.itemsMatched],
      ['Unmatched', result.itemsUnmatched],
      ['Viewing events', result.eventsImported],
      ['Events skipped', result.eventsSkipped],
      ['Ratings', result.ratingsImported]
    ];
    host.append(el('div', { class: 'section' },
      el('div', { class: 'section-head' },
        el('h2', { text: result.dryRun ? 'Dry-run result' : 'Import result' }),
        el('span', { class: 'sub', text: result.dryRun ? 'nothing was written' : 'job ' + (result.jobId || '—') })),
      el('div', { class: 'stats' }, items.map(function (entry) {
        return statCard(entry[0], entry[1], '');
      })),
      result.warnings && result.warnings.length
        ? el('div', { style: 'margin-top:16px' },
            el('div', { class: 'banner' }, el('strong', { text: result.warnings.length + ' warning(s)' }),
              el('ul', { style: 'margin:8px 0 0;padding-left:20px' }, result.warnings.map(function (warning) { return el('li', { text: warning }); }))))
        : null));
  }

  // ----------------------------------------------------------------- account

  async function viewAccount(root) {
    var results = await Promise.all([
      api('/auth/me'),
      api('/profiles'),
      api('/auth/sessions'),
      api('').catch(function () { return null; }),
      api('/settings').catch(function () { return { settings: {}, updatedAt: null }; }),
      api('/notifications').catch(function () { return { notifications: [], unreadCount: 0 }; }),
      api('/server/remote').catch(function () { return { remote: null }; })
    ]);
    var remoteAccess = results[6] && results[6].remote;
    state.me = results[0];
    state.profiles = results[1].profiles;
    state.sessions = results[2].sessions;
    var serverInfo = results[3];
    var settingsData = results[4] || { settings: {}, updatedAt: null };
    var notificationsData = results[5] || { notifications: [], unreadCount: 0 };
    var notifications = notificationsData.notifications || [];

    root.replaceChildren(el('div', { class: 'view-head' },
      el('div', null, el('h1', { text: 'Account' }), el('p', { text: 'Profile, sessions and server details for this console.' }))));

    root.append(el('div', { class: 'split' },
      el('div', null,
        el('div', { class: 'panel panel-pad' },
          el('div', { class: 'section-head' }, el('h2', { text: 'Signed in' })),
          el('dl', { class: 'kv' },
            el('dt', { text: 'Profile' }), el('dd', { text: state.me.profile.name }),
            el('dt', { text: 'Profile id' }), el('dd', { class: 'mono', text: state.me.profile.id }),
            el('dt', { text: 'Role' }), el('dd', { text: state.me.role }),
            el('dt', { text: 'Email' }), el('dd', { text: state.me.email || '—' }),
            el('dt', { text: 'Access expires' }), el('dd', { text: formatDateTime(state.me.expiresAt) })),
          el('div', { class: 'toolbar', style: 'margin-top:18px' },
            el('button', { class: 'btn', type: 'button', onclick: function () { signOut(false); } }, 'Sign out'))),
        el('div', { class: 'panel panel-pad', style: 'margin-top:18px' },
          el('div', { class: 'section-head' }, el('h2', { text: 'Profiles' })),
          el('div', { class: 'list-items' }, state.profiles.map(function (profile) {
            return el('div', { class: 'list-item profile-item' },
              el('div', { class: 'grow' },
                el('div', { class: 'name', text: profile.name + (profile.isDefault ? ' · default' : '') + (profile.isMaster ? ' · master (TVs and tablets)' : '') }),
                el('div', { class: 'note mono', text: profile.id })),
              el('div', { class: 'profile-actions' },
              el('button', {
                class: 'btn small ghost', type: 'button',
                onclick: async function () {
                  var name = prompt('Profile name', profile.name);
                  if (name === null) return;
                  if (!name.trim()) { toast('Name is required', 'error'); return; }
                  try {
                    await api('/profiles/' + profile.id, { method: 'PATCH', body: { name: name.trim() } });
                    toast('Profile renamed', 'ok');
                    renderView();
                  } catch (error) { toast(error.message, 'error'); }
                }
              }, 'Rename'),
              el('button', {
                class: 'btn small ghost', type: 'button',
                onclick: async function () {
                  var url = prompt('Avatar URL (empty clears)', profile.avatar || '');
                  if (url === null) return;
                  try {
                    await api('/profiles/' + profile.id, { method: 'PATCH', body: { avatar: url.trim() ? url.trim() : null } });
                    toast('Avatar updated', 'ok');
                    renderView();
                  } catch (error) { toast(error.message, 'error'); }
                }
              }, 'Avatar'),
              el('button', {
                class: 'btn danger small', type: 'button',
                onclick: async function () {
                  if (!confirm('Delete profile "' + profile.name + '"? Its library, history, ratings and lists are permanently deleted.')) return;
                  try {
                    await api('/profiles/' + profile.id, { method: 'DELETE' });
                    toast('Profile deleted', 'ok');
                    if (profile.id === state.me.profile.id) { signOut(true); return; }
                    state.libraryId = null;
                    state.libraryItems = [];
                    state.activeList = null;
                    renderView();
                  } catch (error) { toast(error.message, 'error'); }
                }
              }, 'Delete'),
              el('button', {
                class: 'btn small ' + (profile.id === state.me.profile.id ? 'active' : ''),
                type: 'button',
                disabled: profile.id === state.me.profile.id || !state.devSub,
                onclick: async function () {
                  if (!state.devSub) { toast('Switch profiles by signing in again', 'error'); return; }
                  try {
                    var result = await rawRequest('/dev/login', { method: 'POST', auth: false, body: { sub: state.devSub, profileId: profile.id } });
                    saveTokens(result.accessToken, result.refreshToken);
                    state.me = await api('/auth/me');
                    toast('Switched to ' + profile.name, 'ok');
                    state.activeList = null;
                    state.libraryId = null;
                    state.libraryItems = [];
                    renderShell();
                  } catch (error) { toast(error.message, 'error'); }
                }
              }, profile.id === state.me.profile.id ? 'Current' : 'Switch')));
          })),
          (function () {
            var input = el('input', { type: 'text', placeholder: 'New profile name' });
            var form = el('form', { class: 'row', style: 'margin-top:14px' },
              el('div', { style: 'flex:1' }, input),
              el('button', { class: 'btn small', type: 'submit' }, 'Create profile'));
            form.addEventListener('submit', async function (event) {
              event.preventDefault();
              if (!input.value.trim()) return;
              try {
                await api('/profiles', { method: 'POST', body: { name: input.value.trim() } });
                toast('Profile created', 'ok');
                renderView();
              } catch (error) { toast(error.message, 'error'); }
            });
            return form;
          })())),
        (function () {
          var area = el('textarea', {
            spellcheck: 'false',
            style: 'font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12.5px'
          });
          area.value = JSON.stringify(settingsData.settings || {}, null, 2);
          var form = el('form', null, area,
            el('div', { class: 'toolbar', style: 'margin-top:10px' },
              el('button', { class: 'btn small primary', type: 'submit' }, 'Save settings'),
              el('span', {
                class: 'muted', style: 'font-size:12px',
                text: settingsData.updatedAt ? 'Updated ' + formatDateTime(settingsData.updatedAt) : 'Not saved yet'
              })));
          form.addEventListener('submit', async function (event) {
            event.preventDefault();
            var parsed;
            try {
              parsed = JSON.parse(area.value);
            } catch (parseError) {
              toast('Settings must be valid JSON', 'error');
              return;
            }
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
              toast('Settings must be a JSON object', 'error');
              return;
            }
            try {
              await api('/settings', { method: 'PUT', body: { settings: parsed } });
              toast('Settings saved', 'ok');
              renderView();
            } catch (error) { toast(error.message, 'error'); }
          });
          return el('div', { class: 'panel panel-pad', style: 'margin-top:18px' },
            el('div', { class: 'section-head' }, el('h2', { text: 'Settings sync' })),
            el('p', { class: 'muted', style: 'font-size:12.5px;margin:0 0 12px', text: 'Player/UI preferences as one JSON document (64 KiB max), synced per profile across your devices.' }),
            form);
        })(),
        el('div', { class: 'panel panel-pad', style: 'margin-top:18px' },
          el('div', { class: 'section-head' }, el('h2', { text: 'Danger zone' })),
          el('p', { class: 'muted', style: 'font-size:12.5px', text: 'Delete your AtlasMedia account: every profile you own (with its library, history, ratings and lists) is permanently deleted, and your memberships in shared profiles are removed.' }),
          el('button', {
            class: 'btn danger small', type: 'button',
            onclick: async function () {
              if (!confirm('Delete your AtlasMedia account? This permanently deletes every profile you own and all of its data.')) return;
              if (!confirm('Are you absolutely sure? This cannot be undone.')) return;
              try {
                await api('/auth/account', { method: 'DELETE' });
                toast('Account deleted', 'ok');
                signOut(true);
              } catch (error) { toast(error.message, 'error'); }
            }
          }, 'Delete my account')),
      el('div', null,
        el('div', { class: 'panel panel-pad' },
          el('div', { class: 'section-head' }, el('h2', { text: 'Sessions' })),
          el('div', { class: 'list-items' }, state.sessions.map(function (session) {
            return el('div', { class: 'list-item' },
              el('div', { class: 'grow' },
                el('div', { class: 'name', text: (session.deviceName || 'Unknown device') + (session.current ? ' · current' : '') }),
                el('div', { class: 'note', text: (session.platform || '—') + ' · last seen ' + formatDateTime(session.lastSeenAt) })),
              el('button', {
                class: 'btn danger small', type: 'button',
                onclick: async function () {
                  try {
                    await api('/auth/sessions/' + session.id, { method: 'DELETE' });
                    if (session.current) { signOut(true); return; }
                    toast('Session revoked', 'ok');
                    renderView();
                  } catch (error) { toast(error.message, 'error'); }
                }
              }, session.current ? 'Sign out' : 'Revoke'));
          }))),
        el('div', { class: 'panel panel-pad', style: 'margin-top:18px' },
          el('div', { class: 'section-head' }, el('h2', { text: 'Server' })),
          el('dl', { class: 'kv' },
            el('dt', { text: 'Version' }), el('dd', { text: serverInfo && serverInfo.version ? serverInfo.version : '—' }),
            el('dt', { text: 'Instance' }), el('dd', { class: 'mono', text: serverInfo && serverInfo.instanceId ? serverInfo.instanceId : '—' }),
            el('dt', { text: 'Metadata' }), el('dd', { text: serverInfo && serverInfo.config ? serverInfo.config.metadata : '—' }),
            el('dt', { text: 'Rate limiting' }), el('dd', { text: serverInfo && serverInfo.config && serverInfo.config.rateLimit === 'disabled' ? 'disabled' : 'enabled' }),
            el('dt', { text: 'Insecure config' }), el('dd', { text: serverInfo && serverInfo.config && serverInfo.config.allowInsecureConfig ? 'yes (development)' : 'no' }),
            el('dt', { text: 'Remote address' }), el('dd', { class: 'mono', text: remoteAccess ? remoteAccess.url : 'off (home network only)' }),
            remoteAccess ? el('dt', { text: 'Certificate' }) : null,
            remoteAccess ? el('dd', { class: 'mono', style: 'word-break:break-all', text: remoteAccess.fingerprint
              ? 'Own certificate. Fingerprint (SHA-256): ' + remoteAccess.fingerprint
              : 'Public certificate (Let’s Encrypt)' }) : null),
          el('p', { class: 'muted', style: 'font-size:12.5px;margin:16px 0 0' },
            'API reference: ',
            el('a', { href: API_PREFIX + '/api', target: '_blank', rel: 'noreferrer' }, '/api'),
            ', health: ',
            el('a', { href: API_PREFIX + '/health', target: '_blank', rel: 'noreferrer' }, '/health'))),
        el('div', { class: 'panel panel-pad', style: 'margin-top:18px' },
          el('div', { class: 'section-head' },
            el('h2', { text: 'Notifications' }),
            notificationsData.unreadCount ? el('span', { class: 'sub', text: notificationsData.unreadCount + ' unread' }) : null),
          notifications.length
            ? el('div', { class: 'list-items' }, notifications.map(function (n) {
                return el('div', { class: 'list-item' },
                  el('div', { class: 'grow' },
                    el('div', { class: 'name', text: n.message }),
                    el('div', { class: 'note', text: n.title + ' · ' + formatDateTime(n.createdAt) })),
                  n.readAt
                    ? null
                    : el('button', {
                        class: 'btn small ghost', type: 'button',
                        onclick: async function () {
                          try {
                            await api('/notifications/' + n.id + '/read', { method: 'POST', body: {} });
                            renderView();
                          } catch (error) { toast(error.message, 'error'); }
                        }
                      }, 'Mark read'));
              }))
            : el('div', { class: 'muted', text: 'No new episode notifications.' }),
          notificationsData.unreadCount
            ? el('div', { class: 'toolbar', style: 'margin-top:12px' },
                el('button', {
                  class: 'btn small', type: 'button',
                  onclick: async function () {
                    try {
                      await api('/notifications/read-all', { method: 'POST', body: {} });
                      renderView();
                    } catch (error) { toast(error.message, 'error'); }
                  }
                }, 'Mark all read'))
            : null),
        el('div', { class: 'panel panel-pad', style: 'margin-top:18px' },
          el('div', { class: 'section-head' }, el('h2', { text: 'Calendar & export' })),
          el('p', { class: 'muted', style: 'font-size:12.5px', text: 'Upcoming episodes for series in your library (next 30 days), and a full JSON export of this profile.' }),
          el('div', { class: 'toolbar' },
            el('button', {
              class: 'btn small', type: 'button',
              onclick: async function () {
                try {
                  await downloadAuthenticated('/calendar?format=ics&days=30', 'nemesis-calendar.ics');
                  toast('Calendar downloaded', 'ok');
                } catch (error) { toast(error.message, 'error'); }
              }
            }, 'Download calendar (.ics)'),
            el('button', {
              class: 'btn small', type: 'button',
              onclick: async function () {
                try {
                  await downloadAuthenticated('/export', 'nemesis-export.json');
                  toast('Export downloaded', 'ok');
                } catch (error) { toast(error.message, 'error'); }
              }
            }, 'Export my data (JSON)')),
          (function () {
            var input = el('input', { type: 'text', readonly: true, placeholder: 'Subscription URL not loaded yet', style: 'margin-top:14px' });
            return el('div', null,
              el('div', { class: 'field', style: 'margin-top:14px' },
                el('label', { text: 'Calendar subscription URL' }),
                input,
                el('span', { class: 'hint', text: 'Add to Google/Apple Calendar as "from URL". Expires in one year; rotating the server token secret revokes it.' })),
              el('button', {
                class: 'btn small ghost', type: 'button', style: 'margin-top:4px',
                onclick: async function () {
                  try {
                    var sub = await api('/calendar/subscription');
                    input.value = sub.url;
                    if (navigator.clipboard) await navigator.clipboard.writeText(sub.url);
                    toast('Subscription URL loaded', 'ok');
                  } catch (error) { toast(error.message, 'error'); }
                }
              }, 'Load subscription URL'));
          })()))));

    // TMDB terms: credit with the TMDB logo wherever TMDB data is shown.
    root.append(el('div', { class: 'panel panel-pad', style: 'margin-top:18px' },
      el('div', { class: 'section-head' }, el('h2', { text: 'Credits and license' })),
      el('div', { style: 'display:flex;gap:14px;align-items:center' },
        el('img', { src: 'data:image/svg+xml,%3Csvg%20fill%3D%22%2301B4E4%22%20role%3D%22img%22%20viewBox%3D%220%200%2024%2024%22%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%3E%3Ctitle%3EThe%20Movie%20Database%3C%2Ftitle%3E%3Cpath%20d%3D%22M6.62%2012a2.291%202.291%200%200%201%202.292-2.295h-.013A2.291%202.291%200%200%201%2011.189%2012a2.291%202.291%200%200%201-2.29%202.291h.013A2.291%202.291%200%200%201%206.62%2012zm10.72-4.062h4.266a2.291%202.291%200%200%200%202.29-2.291%202.291%202.291%200%200%200-2.29-2.296H17.34a2.291%202.291%200%200%200-2.291%202.296%202.291%202.291%200%200%200%202.29%202.29zM2.688%2020.645h8.285a2.291%202.291%200%200%200%202.291-2.292%202.291%202.291%200%200%200-2.29-2.295H2.687a2.291%202.291%200%200%200-2.291%202.295%202.291%202.291%200%200%200%202.29%202.292zm10.881-6.354h.81l1.894-4.586H15.19l-1.154%203.008h-.013l-1.135-3.008h-1.154zm4.208%200h1.011V9.705h-1.011zm2.878%200h3.235v-.93h-2.223v-.933h1.99v-.934h-1.99v-.855h2.107v-.934h-3.112zM1.31%207.941h1.01V4.247h1.31v-.895H0v.895h1.31zm3.747%200h1.011V5.959h1.958v1.984h1.011v-4.59h-1.01v1.711H6.061V3.351H5.057zm5.348%200h3.242v-.933H11.41v-.934h1.99v-.933h-1.99v-.856h2.107v-.934h-3.112zM.162%2014.296h1.005v-3.52h.013l1.167%203.52h.765l1.206-3.52h.013v3.52h1.011v-4.59H3.82L2.755%2012.7h-.013L1.686%209.705H.156zm14.534%206.353h1.641a3.188%203.188%200%200%200%20.98-.149%202.531%202.531%200%200%200%20.824-.437%202.123%202.123%200%200%200%20.567-.713%202.193%202.193%200%200%200%20.223-.983%202.399%202.399%200%200%200-.218-1.07%201.958%201.958%200%200%200-.586-.716%202.405%202.405%200%200%200-.873-.392%204.349%204.349%200%200%200-1.046-.13h-1.519zm1.013-3.656h.596a2.26%202.26%200%200%201%20.606.08%201.514%201.514%200%200%201%20.503.244%201.167%201.167%200%200%201%20.34.412%201.28%201.28%200%200%201%20.13.587%201.546%201.546%200%200%201-.13.658%201.127%201.127%200%200%201-.347.433%201.41%201.41%200%200%201-.518.238%202.797%202.797%200%200%201-.649.07h-.538zm4.686%203.656h1.88a2.997%202.997%200%200%200%20.613-.064%201.735%201.735%200%200%200%20.554-.214%201.221%201.221%200%200%200%20.402-.39%201.105%201.105%200%200%200%20.155-.606%201.188%201.188%200%200%200-.071-.415%201.01%201.01%200%200%200-.204-.34%201.087%201.087%200%200%200-.317-.24%201.297%201.297%200%200%200-.413-.13v-.012a1.203%201.203%200%200%200%20.575-.366.962.962%200%200%200%20.216-.648%201.081%201.081%200%200%200-.149-.603%201.022%201.022%200%200%200-.389-.354%201.673%201.673%200%200%200-.54-.169%204.463%204.463%200%200%200-.6-.041h-1.712zm1.011-3.734h.687a1.4%201.4%200%200%201%20.24.022.748.748%200%200%201%20.22.075.432.432%200%200%201%20.16.147.418.418%200%200%201%20.061.236.47.47%200%200%201-.055.233.433.433%200%200%201-.146.156.62.62%200%200%201-.204.084%201.058%201.058%200%200%201-.23.026h-.745zm0%201.835h.765a1.96%201.96%200%200%201%20.266.02%201.015%201.015%200%200%201%20.26.07.519.519%200%200%201%20.204.152.406.406%200%200%201%20.08.26.481.481%200%200%201-.06.253.519.519%200%200%201-.16.168.62.62%200%200%201-.217.09%201.155%201.155%200%200%201-.237.027H21.4z%22%2F%3E%3C%2Fsvg%3E', alt: 'TMDB', width: '36', height: '36' }),
        el('p', { class: 'note', text: 'This product uses the TMDB API but is not endorsed or certified by TMDB. Metadata and images come from The Movie Database (TMDB).' })),
      el('p', { class: 'note', style: 'margin-top:10px', text: 'AtlasMedia Server is free software under the GNU General Public License version 3 or later, with no warranty. Source code: github.com/jfle/Nemesis-Server.' })));
  }

  // -------------------------------------------------------------------- views

  var VIEWS = { operations:operationsView, sensors:sensorsView, player: playerHome, discover: discoverHome,
    library: viewLibrary,
    history: viewHistory,
    lists: viewLists,
    ratings: viewRatings,
    import: viewImport,
    account: viewAccount
  };

  // --------------------------------------------------------------------- boot

  var retriedIngress = false;
  async function boot() {
    var hash = (location.hash || '').replace('#', '');
    if(location.pathname.endsWith('/web-player')) state.view='player';
    if (VIEWS[hash]) state.view = hash;

    if (!state.token) {
      var bootstrapped = await tryIngressBootstrap();
      if (!bootstrapped) { renderLogin(); return; }
    }
    try {
      state.me = await api('/auth/me');
      state.profiles = (await api('/profiles')).profiles;
      renderShell();
      startRealtime();
    } catch (error) {
      if (error.status === 401) {
        // A saved session can stop working (its profile was deleted, or it expired):
        // inside Home Assistant, sign in again through ingress instead of showing a login page.
        saveTokens('', '');
        if (!retriedIngress && await tryIngressBootstrap()) { retriedIngress = true; return boot(); }
        renderLogin();
      } else {
        renderLogin();
        toast(error.message, 'error');
      }
    }
  }

  boot();
})();
`;

export function renderConsole(options: { devLogin: boolean }): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<meta name="referrer" content="no-referrer"><title>AtlasMedia Console · Web Player</title>
<link rel="icon" href="data:,">
<style>${CONSOLE_CSS}${PLAYER_EXTRA_CSS}.sensor-tabs {display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:16px}
.sensor-tabs input[type=search] {width:min(360px,100%);max-width:100%}
.sensor-tabs label {display:flex;align-items:center;gap:6px}
.sensor-list {margin:16px 0;background:var(--panel);border-radius:14px;overflow:hidden}
.sensor-row {display:grid;grid-template-columns:minmax(0,2fr) minmax(0,1fr) auto;align-items:center;padding:14px 18px;gap:14px;overflow-wrap:anywhere;border-bottom:1px solid var(--line)}
.sensor-row code {display:block;font-size:12px;color:var(--muted);margin-top:5px}
.sensor-row span {font-variant-numeric:tabular-nums}
@media(max-width:650px){.sensor-row{grid-template-columns:minmax(0,1fr) auto}.sensor-row div{grid-column:1/-1}}
.ops-grid {display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,365px),1fr));gap:18px;margin:18px 0}
.ops-card {padding:20px;border:1px solid var(--line);border-radius:16px;background:var(--panel);overflow-wrap:anywhere}
.ops-card header {display:flex;justify-content:space-between;align-items:center;gap:12px;font-size:18px;margin-bottom:6px}
.ops-card header span {font-size:13px;white-space:nowrap}
.ops-on {color:#58dfb3}
.ops-card dl {display:grid;grid-template-columns:1fr 1fr;gap:16px;padding:18px 0;border-block:1px solid var(--line)}
.ops-card dt {font-size:12px;color:var(--muted)}
.ops-card dd {margin:4px 0 0;font-size:14px}
.ops-card progress {width:100%;margin-bottom:12px}
.ops-card .toolbar {gap:6px;flex-wrap:wrap;margin-bottom:10px}
</style>
</head>
<body data-dev-login="${options.devLogin ? '1' : '0'}">
<div id="app"><div class="login-wrap"><div class="loading">Loading…</div></div></div>
<div id="toasts" class="toasts"></div>
<div id="modal-root"></div>
<script src="./hls.min.js"></script><script src="./dash.min.js"></script><script>${CONSOLE_JS}</script>
</body>
</html>`;
}
