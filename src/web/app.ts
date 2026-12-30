/**
 * AtlasMedia Player for the browser: the focused Cast & Remote page opened in
 * the Home Assistant sidebar panel and on dashboard buttons.
 *
 * Same rules as the console: one HTML document with inline CSS and JS, no
 * build step, `textContent` for all title data. Playback and casting reuse the
 * console's web player (PLAYER), which streams through /api/web/play and the
 * server's HLS conversion. Full library/admin tools stay in the console.
 */
import { genres, themes } from '../metadata/catalogs.js';
import { PLAYER, PLAYER_EXTRA_CSS } from './player.js';
import { BRAND_ICON } from './brand.js';

/** Routes that open the player (legacy dashboard button paths are kept as home aliases). */
export const PLAYER_ROUTES = ['home', 'discover', 'search', 'library', 'history'] as const;

const APP_CSS = String.raw`
:root{--bg:#07050d;--bg2:#100a1e;--card:#1a1230;--panel:rgba(22,15,40,.56);--panel-2:rgba(32,22,58,.56);--line:rgba(255,255,255,.11);--text:#f8f5ff;--muted:#a89cc4;
  --accent:#c6abff;--accent-2:#e8ddff;--blue:#6c46e8;--ok:#63e6b0;--danger:#ff8d96;--warn:#ffb454;--shadow:0 28px 80px rgba(0,0,0,.55);--glass:rgba(20,13,38,.56);--glass-border:rgba(255,255,255,.13);--radius:24px}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
[hidden]{display:none!important}
html{background:var(--bg)}
body{margin:0;min-height:100dvh;background:
  radial-gradient(circle at 12% -8%,rgba(104,64,205,.42),transparent 42%),
  radial-gradient(circle at 92% 4%,rgba(32,92,132,.32),transparent 38%),
  radial-gradient(circle at 55% 110%,rgba(53,31,105,.32),transparent 48%),#07050d;
  color:var(--text);font:15px/1.5 -apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",Roboto,system-ui,sans-serif;-webkit-font-smoothing:antialiased;background-attachment:fixed}
button,input,select,textarea{font:inherit;color:inherit}
a{color:inherit;text-decoration:none}
img{display:block}
:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
.topbar{position:sticky;top:0;z-index:30;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:calc(12px + env(safe-area-inset-top)) max(16px,calc((100vw - 1180px)/2 + 20px)) 12px;background:rgba(11,7,22,.55);-webkit-backdrop-filter:blur(26px) saturate(160%);backdrop-filter:blur(26px) saturate(160%);border-bottom:1px solid var(--glass-border);box-shadow:0 14px 38px rgba(0,0,0,.18)}
.brand{display:flex;align-items:center;gap:11px;min-width:0}
.brand-badge{width:44px;height:44px;border-radius:14px;overflow:hidden;flex:none;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.06);box-shadow:0 10px 24px rgba(0,0,0,.32)}
.brand-badge img{width:100%;height:100%;object-fit:cover}
.brand-name{font-size:17px;font-weight:750;letter-spacing:-.025em;line-height:1.15}
.brand-sub{font-size:11px;font-weight:650;letter-spacing:.14em;text-transform:uppercase;color:var(--accent)}
.top-actions{display:flex;align-items:center;gap:8px}
.menu{display:flex;align-items:center;gap:4px;padding:4px;border:1px solid var(--glass-border);border-radius:999px;background:rgba(255,255,255,.055);-webkit-backdrop-filter:blur(18px) saturate(140%);backdrop-filter:blur(18px) saturate(140%);box-shadow:inset 0 1px 0 rgba(255,255,255,.08),0 10px 28px rgba(0,0,0,.16);overflow-x:auto;max-width:100%}
.menu-link{display:inline-flex;align-items:center;justify-content:center;padding:8px 16px;border-radius:999px;font-size:13px;font-weight:650;color:var(--muted);white-space:nowrap;transition:background .16s ease,color .16s ease,box-shadow .16s ease;letter-spacing:-.005em}
.menu-link:hover{color:var(--text);background:rgba(255,255,255,.08)}
.menu-link.active{background:linear-gradient(145deg,#fff,#dbc9ff);color:#170f2c;box-shadow:0 8px 22px rgba(170,140,255,.26)}
.menu-link.system{color:var(--accent);border:1px solid rgba(198,171,255,.22)}
.menu-link.system:hover{background:rgba(198,171,255,.12);color:#fff}
.stat-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:12px;margin:0 0 24px}
.stat{padding:16px 18px;border-radius:20px;border:1px solid var(--glass-border);background:rgba(255,255,255,.045);-webkit-backdrop-filter:blur(18px);backdrop-filter:blur(18px);box-shadow:0 12px 28px rgba(0,0,0,.16)}
.stat-label{font-size:11px;font-weight:650;letter-spacing:.1em;text-transform:uppercase;color:var(--muted)}
.stat-value{font-size:26px;font-weight:750;letter-spacing:-.03em;margin:3px 0 2px}
.stat-note{font-size:12px;color:var(--muted)}
.discover-bar{display:flex;flex-direction:column;gap:11px;padding:15px;border-radius:24px;border:1px solid var(--glass-border);background:rgba(255,255,255,.045);-webkit-backdrop-filter:blur(20px) saturate(140%);backdrop-filter:blur(20px) saturate(140%);box-shadow:0 16px 40px rgba(0,0,0,.16);margin:0 0 22px}
.discover-bar .chips{margin:0}
.catalog-strip{flex-wrap:wrap;overflow:visible;gap:8px 14px;padding:2px 1px 4px}
.catalog-group{display:flex;align-items:center;gap:7px;flex-wrap:wrap;padding-right:14px;border-right:1px solid rgba(255,255,255,.08)}
.catalog-group:last-child{padding-right:0;border-right:0}
.chip-group{flex:none;font-size:10px;font-weight:750;letter-spacing:.12em;text-transform:uppercase;color:var(--muted);margin:0 1px 0 2px;white-space:nowrap;align-self:center}
@media (max-width:760px){.catalog-group{padding-right:0;border-right:0;flex-basis:100%}}
.filter-strip{flex-wrap:wrap}
.filter-pill{display:inline-flex;align-items:center;gap:7px;padding:8px 14px;border-radius:999px;border:1px solid var(--glass-border);background:rgba(255,255,255,.055);color:var(--muted);cursor:pointer;font-size:13px;font-weight:600;-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);transition:background .16s ease,border-color .16s ease}
.filter-pill:hover{background:rgba(255,255,255,.1)}
.filter-pill.on{color:#fff;border-color:rgba(198,171,255,.45);background:rgba(198,171,255,.14)}
.filter-pill .pill-k{font-size:10px;text-transform:uppercase;letter-spacing:.09em;color:var(--muted)}
.filter-pill b{color:var(--text);font-weight:650}
.filter-pill.on b{color:#fff}
.filter-pill .pill-caret{font-size:10px;opacity:.6}
.instant-pill.on{background:linear-gradient(145deg,#fff,#dbc9ff)!important;color:#170f2c!important;border-color:transparent!important}
.clear-pill{color:var(--danger);border-color:rgba(255,141,150,.3);background:rgba(255,141,150,.08)}
.discover-keyword{width:min(260px,100%)}
.filter-options{display:flex;flex-direction:column;gap:8px}
.opt{display:flex;align-items:center;gap:10px;width:100%;padding:12px 14px;border-radius:16px;border:1px solid var(--glass-border);background:rgba(255,255,255,.045);color:var(--text);cursor:pointer;text-align:left;font-size:14px;font-weight:600}
.opt:hover{background:rgba(255,255,255,.1)}
.opt[aria-pressed="true"]{border-color:rgba(198,171,255,.55);background:rgba(198,171,255,.15)}
.opt-check{width:16px;flex:none;color:var(--accent)}
main{min-height:calc(100dvh - 68px)}
.page{max-width:1180px;margin:0 auto;padding:22px 20px calc(54px + env(safe-area-inset-bottom))}
h1{font-size:clamp(28px,4vw,44px);line-height:1.08;margin:0 0 12px;letter-spacing:-.045em;font-weight:760}
h2.row-title{font-size:19px;margin:0;letter-spacing:-.02em;font-weight:720}
.meta{color:var(--muted);font-size:13px}
.eyebrow{display:inline-flex;align-items:center;gap:8px;margin-bottom:8px;color:var(--accent);font-size:11px;font-weight:750;letter-spacing:.18em;text-transform:uppercase}
.welcome{display:flex;flex-direction:column;gap:16px;padding:24px;margin:0 0 26px;border-radius:30px;background:linear-gradient(135deg,rgba(44,27,82,.64),rgba(15,9,29,.5));border:1px solid var(--glass-border);-webkit-backdrop-filter:blur(26px) saturate(140%);backdrop-filter:blur(26px) saturate(140%);box-shadow:0 26px 70px rgba(0,0,0,.26),inset 0 1px 0 rgba(255,255,255,.1);position:relative;overflow:hidden}
.welcome::after{content:"";position:absolute;width:320px;height:320px;border-radius:50%;right:-90px;top:-150px;background:radial-gradient(circle,rgba(198,171,255,.22),transparent 65%);pointer-events:none}
.welcome-top{display:flex;align-items:center;gap:16px;position:relative;z-index:1}
.welcome .brand-badge{width:64px;height:64px;border-radius:20px}
.welcome-copy{position:relative;z-index:1}
.welcome h1{margin:0 0 8px}
.lead{margin:0;max-width:660px;color:#ded5f0;font-size:15px;line-height:1.6}
.welcome .toolbar{margin:2px 0 0;position:relative;z-index:1}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:42px;padding:10px 18px;border-radius:999px;border:1px solid var(--glass-border);background:rgba(255,255,255,.075);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);font-weight:650;font-size:14px;cursor:pointer;color:var(--text);transition:background .16s ease,border-color .16s ease,transform .16s ease,box-shadow .16s ease;-webkit-tap-highlight-color:transparent}
.btn:hover{background:rgba(255,255,255,.13);border-color:rgba(255,255,255,.22)}
.btn:active{transform:scale(.97)}
.btn:disabled{opacity:.45;cursor:not-allowed}
.btn.primary{background:linear-gradient(145deg,#fff,#ddccff);color:#160f2a;border-color:rgba(255,255,255,.7);box-shadow:0 10px 28px rgba(180,150,255,.28)}
.btn.primary:hover{background:linear-gradient(145deg,#fff,#efe6ff)}
.btn.ghost{background:rgba(255,255,255,.04);border-color:transparent}
.btn.ghost:hover{background:rgba(255,255,255,.1)}
.btn.small{min-height:34px;padding:6px 13px;font-size:12px}
.banner{background:rgba(64,42,112,.42);-webkit-backdrop-filter:blur(18px);backdrop-filter:blur(18px);border:1px solid rgba(198,171,255,.22);border-radius:18px;padding:14px 18px;margin:0 0 18px;box-shadow:0 12px 30px rgba(0,0,0,.18)}
.section{margin-top:30px}
.section-head{display:flex;align-items:flex-end;justify-content:space-between;gap:14px;flex-wrap:wrap;margin-bottom:14px}
.section-head .meta{margin-top:4px}
.toolbar{display:flex;gap:9px;flex-wrap:wrap;align-items:center;margin:10px 0}
.field{display:flex;flex-direction:column;gap:6px;margin:10px 0}
.check{display:inline-flex;gap:6px;align-items:center}
select,input[type=search],input[type=text],input[type=number],input[type=url],input[type=password],textarea{background:rgba(255,255,255,.065);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);border:1px solid var(--glass-border);border-radius:14px;padding:11px 14px;color:var(--text);outline:none;transition:border-color .16s ease,background .16s ease,box-shadow .16s ease}
select:focus,input:focus,textarea:focus{border-color:rgba(198,171,255,.55);background:rgba(255,255,255,.09);box-shadow:0 0 0 4px rgba(150,114,255,.14)}
select option{background:#171024;color:var(--text)}
input::placeholder,textarea::placeholder{color:rgba(200,188,224,.55)}
.searchbox{width:min(330px,100%);border-radius:999px!important;padding:11px 17px!important;background:rgba(255,255,255,.07)!important}
.chips{display:flex;gap:8px;flex-wrap:wrap}
.chip{padding:8px 15px;border-radius:999px;border:1px solid var(--glass-border);background:rgba(255,255,255,.055);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);cursor:pointer;color:var(--muted);font-size:13px;font-weight:600;transition:all .16s ease}
.chip:hover{color:var(--text);background:rgba(255,255,255,.1)}
.chip.on{background:linear-gradient(145deg,#fff,#dbc9ff);color:#170f2c;border-color:transparent;font-weight:750;box-shadow:0 8px 22px rgba(170,140,255,.26)}
.row{display:flex;gap:15px;overflow-x:auto;padding:4px 2px 10px;scroll-snap-type:x proximity;scrollbar-width:thin;scrollbar-color:rgba(255,255,255,.18) transparent}
.row .tile{width:152px;flex:none;scroll-snap-align:start}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(148px,1fr));gap:22px 16px}
.tile{background:none;border:0;padding:0;text-align:left;cursor:pointer;color:inherit;min-width:0}
.tile .poster{aspect-ratio:2/3;border-radius:18px;overflow:hidden;background:linear-gradient(160deg,#241a40,#150f28);position:relative;box-shadow:0 14px 32px rgba(0,0,0,.32);transition:transform .2s ease,box-shadow .2s ease;border:1px solid rgba(255,255,255,.08)}
.tile:hover .poster,.tile:focus-visible .poster{transform:translateY(-4px) scale(1.015);box-shadow:0 22px 44px rgba(0,0,0,.45),0 0 0 1px rgba(198,171,255,.25)}
.tile .poster img{width:100%;height:100%;object-fit:cover}
.tile .poster .fallback{position:absolute;inset:0;display:grid;place-items:center;font-size:28px;font-weight:800;color:var(--muted);background:radial-gradient(circle at 30% 20%,rgba(124,90,255,.25),transparent 60%)}
.tile .poster .prog{position:absolute;left:0;right:0;bottom:0;height:4px;background:rgba(255,255,255,.22)}
.tile .poster .prog i{display:block;height:100%;background:linear-gradient(90deg,#a98cff,#fff);box-shadow:0 0 12px rgba(180,150,255,.8)}
.tile .poster .badge{position:absolute;top:8px;right:8px;background:rgba(10,6,20,.72);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);border:1px solid rgba(255,255,255,.15);border-radius:999px;padding:3px 8px;font-size:11px;color:#d8f8e8}
.tile .name{margin-top:9px;font-weight:650;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;letter-spacing:-.01em}
.tile .sub{font-size:12px;color:var(--muted);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tile .why{font-size:11px;color:#b9a6e8;margin-top:3px;line-height:1.3;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.wide .poster{aspect-ratio:16/9;border-radius:20px}
.row .tile.wide{width:264px}
.status{color:var(--muted);padding:18px 0}
.credit{display:flex;gap:14px;align-items:center;flex-wrap:wrap;margin-top:44px;padding:16px 18px;border:1px solid var(--glass-border);border-radius:20px;background:rgba(255,255,255,.035);-webkit-backdrop-filter:blur(16px);backdrop-filter:blur(16px);color:var(--muted);font-size:12px}
.login{min-height:100dvh;display:grid;place-items:center;padding:24px;position:relative}
.login:before{content:"";position:absolute;width:520px;height:520px;border-radius:50%;background:radial-gradient(circle,rgba(124,90,255,.32),transparent 65%);top:-160px;left:50%;transform:translateX(-50%);pointer-events:none}
.login .card{position:relative;width:100%;max-width:440px;background:linear-gradient(160deg,rgba(36,23,66,.62),rgba(12,8,24,.66));-webkit-backdrop-filter:blur(34px) saturate(160%);backdrop-filter:blur(34px) saturate(160%);border:1px solid rgba(255,255,255,.16);border-radius:32px;padding:32px;box-shadow:0 34px 100px rgba(0,0,0,.55),inset 0 1px 0 rgba(255,255,255,.12)}
.brand-lockup{display:flex;align-items:center;gap:16px;margin-bottom:16px}
.brand-lockup .brand-badge{width:62px;height:62px;border-radius:20px}
.brand-lockup h1{margin:0;font-size:28px;letter-spacing:-.035em}
.brand-tag{color:var(--muted);font-size:13px;margin:2px 0 0}
details{margin:8px 0}
summary{cursor:pointer;color:var(--muted);font-size:13px;font-weight:600}
details[open]>summary{color:var(--text)}
.episodes{display:flex;flex-direction:column;gap:11px;max-height:54vh;overflow-y:auto;padding-right:4px;margin-top:12px}
.ep{display:flex;gap:16px;align-items:center;background:rgba(255,255,255,.045);-webkit-backdrop-filter:blur(18px);backdrop-filter:blur(18px);border:1px solid var(--glass-border);border-radius:18px;padding:10px;cursor:pointer;text-align:left;color:inherit;transition:background .16s ease,transform .16s ease,border-color .16s ease;box-shadow:0 8px 24px rgba(0,0,0,.14)}
.ep:hover,.ep:focus-visible{background:rgba(255,255,255,.09);border-color:rgba(198,171,255,.3);transform:translateY(-1px)}
.ep:disabled{opacity:.5;cursor:not-allowed;transform:none}
.ep .still{width:170px;aspect-ratio:16/9;border-radius:12px;overflow:hidden;background:var(--card);flex:none;position:relative}
.ep .still img{width:100%;height:100%;object-fit:cover}
.ep .still .prog{position:absolute;left:0;right:0;bottom:0;height:4px;background:rgba(255,255,255,.25)}
.ep .still .prog i{display:block;height:100%;background:var(--accent)}
.ep .t{font-weight:700;letter-spacing:-.01em}
.ep .d{font-size:13px;color:var(--muted);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;margin-top:3px}
.ep .w{margin-left:auto;color:var(--ok);font-size:12px;font-weight:650;padding:5px 10px;border-radius:999px;background:rgba(99,230,176,.1);border:1px solid rgba(99,230,176,.2);flex:none}
.modal-backdrop{position:fixed;inset:0;background:rgba(5,3,10,.5);-webkit-backdrop-filter:blur(22px) saturate(130%);backdrop-filter:blur(22px) saturate(130%);display:grid;place-items:center;padding:20px;z-index:40;overflow-y:auto}
.modal{width:100%;max-width:1180px;background:linear-gradient(160deg,rgba(34,22,62,.62),rgba(12,8,24,.72));-webkit-backdrop-filter:blur(34px) saturate(160%);backdrop-filter:blur(34px) saturate(160%);border:1px solid rgba(255,255,255,.16);border-radius:30px;box-shadow:0 40px 120px rgba(0,0,0,.7),inset 0 1px 0 rgba(255,255,255,.12);overflow:hidden;max-height:calc(100dvh - 40px);display:flex;flex-direction:column}
.modal>div{display:flex;flex-direction:column;min-height:0;flex:1 1 auto}
.modal-head{display:flex;gap:16px;padding:16px 22px;border-bottom:1px solid rgba(255,255,255,.1);background:rgba(255,255,255,.025)}
.modal-head h2{margin:0;font-size:20px;letter-spacing:-.02em}
.modal-body{padding:18px 22px;overflow-y:auto}
.modal-body video{max-height:70vh!important;border-radius:18px;background:#000;box-shadow:0 18px 44px rgba(0,0,0,.4)}
.modal-close{margin-left:auto;align-self:flex-start}
.toasts{position:fixed;right:20px;bottom:20px;display:flex;flex-direction:column;gap:8px;z-index:80}
.toast{background:rgba(26,17,48,.72);-webkit-backdrop-filter:blur(24px) saturate(150%);backdrop-filter:blur(24px) saturate(150%);border:1px solid var(--glass-border);border-radius:16px;padding:12px 16px;box-shadow:var(--shadow)}
.toast.error{border-color:rgba(255,141,150,.6)}
::-webkit-scrollbar{width:10px;height:10px}
::-webkit-scrollbar-thumb{background:rgba(255,255,255,.14);border-radius:999px;border:2px solid transparent;background-clip:padding-box}
::-webkit-scrollbar-track{background:transparent}
@media (max-width:760px){
  .page{padding:18px 14px calc(42px + env(safe-area-inset-bottom))}
  .topbar{padding:calc(10px + env(safe-area-inset-top)) 14px 10px;flex-wrap:wrap;row-gap:9px}
  .menu{order:3;width:100%;justify-content:space-between}
  .menu-link{flex:1;padding:9px 8px;font-size:12px}
  .brand-badge{width:40px;height:40px;border-radius:12px}
  .welcome{padding:20px 18px;border-radius:26px}
  .welcome .brand-badge{width:54px;height:54px;border-radius:17px}
  .welcome h1{font-size:29px}
  .grid{grid-template-columns:repeat(auto-fill,minmax(108px,1fr));gap:18px 11px}
  .row .tile{width:122px}
  .row .tile.wide{width:224px}
  .searchbox{width:100%}
  .modal-backdrop{padding:8px}
  .modal{border-radius:24px;max-height:calc(100dvh - 16px)}
  .modal-body{padding:14px}
  .ep{padding:9px;border-radius:16px;gap:12px}
  .ep .still{width:112px}
  .login .card{padding:26px 20px;border-radius:26px}
}
`;

const APP_JS = String.raw`
'use strict';
(function(){
  var TOKEN_KEY='nemesis.access',REFRESH_KEY='nemesis.refresh';
  var app=document.getElementById('app'),modalRoot=document.getElementById('modal-root'),toastRoot=document.getElementById('toasts');
  var ROUTES=${JSON.stringify(PLAYER_ROUTES)};
  var BRAND_ICON=${JSON.stringify(BRAND_ICON)};
  var DISCOVER_GENRES=${JSON.stringify(genres)};
  var DISCOVER_THEMES=${JSON.stringify(Object.entries(themes).map(([id,t])=>[id,t.name]))};
  var state={token:localStorage.getItem(TOKEN_KEY)||'',refresh:localStorage.getItem(REFRESH_KEY)||'',me:null,libraryId:null,libraries:[],index:null};
  var START=null;
  var PREFIX=(function(){
    var parts=(location.pathname||'/').split('/');
    var last=parts[parts.length-1];
    if(last==='web-player'){START='home';parts.pop()}
    else if(ROUTES.indexOf(last)>=0){START=last;parts.pop()}
    else if(last==='')parts.pop();
    return parts.join('/');
  })();
  function apiUrl(path){return PREFIX+'/api'+path}
  function el(tag,props){
    var node=document.createElement(tag);
    if(props)Object.keys(props).forEach(function(key){
      var value=props[key];
      if(value===undefined||value===null||value===false)return;
      if(key==='class')node.className=value;
      else if(key==='text')node.textContent=String(value);
      else if(key==='html')node.innerHTML=value;
      else if(key==='style'&&typeof value==='object')Object.assign(node.style,value);
      else if(key.indexOf('on')===0&&typeof value==='function')node.addEventListener(key.slice(2).toLowerCase(),value);
      else node.setAttribute(key,value===true?'':String(value));
    });
    for(var i=2;i<arguments.length;i++)add(node,arguments[i]);
    return node;
  }
  function add(node,child){
    if(child===null||child===undefined||child===false)return;
    if(Array.isArray(child)){child.forEach(function(c){add(node,c)});return}
    node.append(child instanceof Node?child:document.createTextNode(String(child)));
  }
  function initials(t){return String(t||'?').split(/\s+/).slice(0,2).map(function(w){return w[0]||''}).join('').toUpperCase()}
  function toast(message,kind){
    var node=el('div',{class:'toast'+(kind?' '+kind:''),role:'status',text:message});
    toastRoot.append(node);setTimeout(function(){node.remove()},4200);
  }
  function saveTokens(access,refresh){
    state.token=access||'';state.refresh=refresh||'';
    if(state.token)localStorage.setItem(TOKEN_KEY,state.token);else localStorage.removeItem(TOKEN_KEY);
    if(state.refresh)localStorage.setItem(REFRESH_KEY,state.refresh);else localStorage.removeItem(REFRESH_KEY);
  }
  async function rawRequest(path,options){
    options=options||{};
    var init={method:options.method||'GET',headers:{}};
    if(options.auth!==false&&state.token)init.headers.Authorization='Bearer '+state.token;
    if(options.body!==undefined){init.headers['Content-Type']='application/json';init.body=JSON.stringify(options.body)}
    var response=await fetch(apiUrl(path),init);
    var text=await response.text(),data=null;
    if(text){try{data=JSON.parse(text)}catch(e){data=text}}
    if(response.ok)return data;
    var error=new Error(data&&data.error&&data.error.message?data.error.message:'Request failed ('+response.status+')');
    error.status=response.status;throw error;
  }
  async function api(path,options){
    options=options||{};
    try{return await rawRequest(path,options)}
    catch(error){
      if(error.status!==401||options.retried)throw error;
      if(state.refresh){
        var r=await fetch(apiUrl('/auth/refresh'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({refreshToken:state.refresh})});
        if(r.ok){var d=await r.json();saveTokens(d.accessToken,d.refreshToken);return rawRequest(path,Object.assign({},options,{retried:true}))}
      }
      saveTokens('','');
      if(await ingress())return rawRequest(path,Object.assign({},options,{retried:true}));
      throw error;
    }
  }
  async function ingress(){
    try{
      var r=await fetch(apiUrl('/auth/ingress'),{method:'POST',headers:{'X-Nemesis-Ingress':'1'}});
      if(!r.ok)return false;
      var d=await r.json();
      if(!d||!d.accessToken)return false;
      saveTokens(d.accessToken,d.refreshToken);return true;
    }catch(e){return false}
  }
  function closeModal(){modalRoot.replaceChildren();document.removeEventListener('keydown',onEscape)}
  function onEscape(e){if(e.key==='Escape')closeModal()}
  function openModal(content,options){
    options=options||{};modalRoot.replaceChildren();
    var overlay=el('div',{class:'modal-backdrop'}),card=el('div',{class:'modal'},content);
    overlay.append(card);
    overlay.addEventListener('click',function(e){if(e.target===overlay&&options.dismissible!==false)closeModal()});
    modalRoot.append(overlay);document.addEventListener('keydown',onEscape);
    return card;
  }
  function modalHeader(title,subtitle){
    return el('div',{class:'modal-head'},el('div',{style:'flex:1;min-width:0'},el('h2',{text:title}),el('div',{class:'meta',text:subtitle||''})),
      el('button',{class:'btn ghost small modal-close',type:'button',onclick:closeModal},'Close'));
  }
  var VIEWS=['home','discover','search','library','history'];
  function viewFromLocation(){
    var hash=(location.hash||'').replace(/^#\/?/,'').split('/')[0];
    if(VIEWS.indexOf(hash)>=0)return hash;
    if(!location.hash&&START&&VIEWS.indexOf(START)>=0)return START;
    return 'home';
  }
  var currentView=viewFromLocation();
  function navigate(view){
    if(VIEWS.indexOf(view)<0)view='home';
    if((location.hash||'')==='#/'+view){currentView=view;render()}
    else location.hash='#/'+view;
  }
  async function afterLogin(){await start()}
  async function loadLibraries(){
    var result=await api('/libraries');
    state.libraries=result.libraries;
    if(!state.libraries.some(function(l){return l.id===state.libraryId})){
      var preferred=state.libraries.filter(function(l){return l.isDefault})[0]||state.libraries[0];
      state.libraryId=preferred?preferred.id:null;state.index=null;
    }
  }

  // The shared web player: playback, subtitles, casting and the iPhone cast remote.
  ${PLAYER}

  async function libraryIndex(){
    if(state.index)return state.index;
    await loadLibraries();
    var index={},items=[];
    if(state.libraryId){
      for(var offset=0;offset<5000;offset+=200){
        var page=await api('/libraries/'+state.libraryId+'/items?category=both&limit=200&offset='+offset+'&sort=updated_desc');
        page.items.forEach(function(i){index[i.mediaType+':'+i.tmdbId]=i;items.push(i)});
        if(page.items.length<200)break;
      }
    }
    state.index={byKey:index,items:items};
    return state.index;
  }
  var detailCache={};
  function details(type,id){
    var key=type+':'+id;
    return detailCache[key]||(detailCache[key]=api('/metadata/'+type+'/'+encodeURIComponent(id)).then(function(r){return r.details}).catch(function(e){delete detailCache[key];throw e}));
  }
  function play(entry,season,episode,onClose){
    var idx=state.index&&state.index.byKey[entry.mediaType+':'+entry.tmdbId];
    var item={id:idx?idx.id:'discover-'+entry.mediaType+'-'+entry.tmdbId,mediaType:entry.mediaType,tmdbId:String(entry.tmdbId),title:entry.title+(season!=null&&entry.mediaType==='series'?' · S'+season+' E'+episode:'')};
    playMedia(item,season==null?undefined:season,episode==null?undefined:episode,onClose);
  }
  function tile(entry,opts){
    opts=opts||{};
    return el('button',{class:'tile'+(opts.wide?' wide':''),type:'button',title:entry.title||'',onclick:opts.onclick},
      el('div',{class:'poster'},entry.poster?el('img',{src:entry.poster,alt:'',loading:'lazy'}):el('div',{class:'fallback',text:initials(entry.title)}),
        opts.badge?el('span',{class:'badge',text:opts.badge}):null,
        opts.progress?el('div',{class:'prog'},el('i',{style:'width:'+Math.round(opts.progress*100)+'%'})):null),
      el('div',{class:'name',text:entry.title||''}),
      el('div',{class:'sub',text:opts.sub!==undefined?opts.sub:[entry.year,entry.mediaType==='series'?'Series':'Movie',entry.voteAverage?'★ '+entry.voteAverage.toFixed(1):''].filter(Boolean).join(' · ')}),
      opts.why?el('div',{class:'why',text:opts.why}):null);
  }
  // from: the episode whose player just closed, so the list reopens at it with its new progress.
  async function openSeriesPicker(item,from){
    var body=el('div',{class:'status',text:'Loading episodes…'});
    openModal(el('div',null,modalHeader(item.title,'Choose an episode to play and cast'),
      el('div',{class:'modal-body'},body)),{dismissible:true});
    try{
      var results=await Promise.all([details('series',item.tmdbId),Promise.resolve(from&&from.saved).then(function(){return api('/history/series/'+encodeURIComponent(item.tmdbId))}).catch(function(){return null})]);
      if(!body.isConnected)return;
      var d=results[0],h=results[1];
      var targets=(h&&h.targets)||[];
      var latest=targets.slice().sort(function(a,b){return String(b.lastWatchedAt).localeCompare(String(a.lastWatchedAt))})[0];
      var seasons=(d.seasons||[]).filter(function(s){return s.seasonNumber>0||(d.seasons||[]).length===1});
      if(!seasons.length){body.textContent='No episodes found.';return}
      var pick=el('select',{'aria-label':'Season'},seasons.map(function(s){return el('option',{value:s.seasonNumber,text:s.name||'Season '+s.seasonNumber})}));
      pick.value=String(from?from.season:latest&&latest.season!=null?latest.season:seasons[0].seasonNumber);
      if(!pick.value)pick.value=String(seasons[0].seasonNumber);
      var list=el('div',{class:'episodes'});
      async function loadSeason(){
        list.replaceChildren(el('div',{class:'status',text:'Loading episodes…'}));
        try{
          var s=(await api('/metadata/series/'+encodeURIComponent(item.tmdbId)+'/seasons/'+pick.value)).season;
          var today=new Date().toISOString().slice(0,10);
          list.replaceChildren.apply(list,s.episodes.map(function(e){
            var t=targets.filter(function(x){return x.season===+pick.value&&x.episode===e.episodeNumber})[0];
            var aired=!e.airDate||e.airDate<=today;
            return el('button',{class:'ep',type:'button',disabled:!aired,onclick:function(){
              var season=+pick.value,episode=e.episodeNumber;
              closeModal();play(item,season,episode,function(saved){openSeriesPicker(item,{season:season,episode:episode,saved:saved})});
            }},
              el('div',{class:'still'},e.still?el('img',{src:e.still,alt:'',loading:'lazy'}):null,
                t&&!t.watched&&t.progress?el('div',{class:'prog'},el('i',{style:'width:'+Math.round(t.progress*100)+'%'})):null),
              el('div',{style:'min-width:0'},el('div',{class:'t',text:e.episodeNumber+'. '+(e.name||'Episode '+e.episodeNumber)}),
                el('div',{class:'meta',text:[e.airDate,e.runtimeMinutes?e.runtimeMinutes+' min':''].filter(Boolean).join(' · ')+(aired?'':' · not aired yet')}),
                el('div',{class:'d',text:e.overview||''})),
              t&&t.watched?el('span',{class:'w',text:'✓ Watched'}):null);
          }));
          var at=from?s.episodes.findIndex(function(e){return e.episodeNumber===from.episode}):-1;
          from=null;
          if(at>=0)list.children[at].focus();
        }catch(err){list.replaceChildren(el('div',{class:'status',text:err.message}))}
      }
      pick.onchange=loadSeason;
      body.replaceWith(el('div',null,el('div',{class:'toolbar'},el('span',{class:'meta',text:'Season'}),pick),list));
      loadSeason();
    }catch(err){body.textContent=err.message}
  }
  var refreshContinue=function(){};
  window.addEventListener('atlasmedia:played',function(){refreshContinue()});
  function episodeSection(){
    var holder=el('div',{class:'row'},el('div',{class:'status',text:'Loading…'}));
    var section=el('section',{class:'section'},holder);
    var shown=null,request=0;
    // Runs when Home opens and after a player closes. The old row stays until new data is ready.
    async function load(){
      var id=++request;
      var r=await api('/history/continue-watching?limit=16');
      var key=JSON.stringify(r.items);
      if(!section.isConnected||id!==request||key===shown)return;
      var nodes=await Promise.all(r.items.map(async function(h){
        var d=await details(h.mediaType,h.tmdbId).catch(function(){return null});
        if(!d)return null;
        var label=h.season!=null?'S'+h.season+' E'+h.episode:'Movie';
        var left=h.durationSeconds&&h.playheadSeconds?' · '+Math.max(1,Math.round((h.durationSeconds-h.playheadSeconds)/60))+' min left':'';
        return tile(d,{wide:true,progress:h.progress,sub:label+left,onclick:function(){play(d,h.season,h.episode)}});
      }));
      if(!section.isConnected||id!==request)return;
      var visible=nodes.filter(Boolean);
      shown=key;section.hidden=!visible.length;
      if(!visible.length)return;
      var left=holder.scrollLeft;
      if(section.children.length===1)section.prepend(el('div',{class:'section-head'},el('div',null,el('h2',{class:'row-title',text:'Continue watching'}),el('div',{class:'meta',text:'Resume on this device, then press Cast to send it to your TV.'}))));
      holder.replaceChildren.apply(holder,visible);
      holder.scrollLeft=left;
    }
    refreshContinue=function(){load().catch(function(){if(shown===null)section.hidden=true})};
    refreshContinue();
    return section;
  }
  function pageIntro(eyebrow,title,lead,extra){
    return el('section',{class:'welcome'},
      el('div',{class:'welcome-top'},
        el('div',{class:'brand-badge'},el('img',{src:BRAND_ICON,alt:'AtlasMedia'})),
        el('div',null,el('div',{class:'eyebrow',text:eyebrow}),el('h1',{text:title}))),
      el('p',{class:'lead',text:lead}),
      extra||null);
  }
  function footnote(){
    return el('footer',{class:'credit'},
      el('div',null,el('div',{text:'This product uses the TMDB API but is not endorsed or certified by TMDB. Metadata and images come from The Movie Database (TMDB).'}),
        el('div',{text:'AtlasMedia Server is free software under the GNU General Public License version 3 or later, with no warranty. Source code: github.com/jfle/Nemesis-Server.'})));
  }
  function formatHistoryDate(value){
    if(!value)return '';
    var d=new Date(value);
    if(isNaN(d.getTime()))return '';
    return d.toLocaleDateString(undefined,{month:'short',day:'numeric'});
  }
  function formatWatchMinutes(minutes){
    var value=Number(minutes||0);
    if(value<60)return Math.round(value)+'m';
    var hours=Math.floor(value/60),rest=Math.round(value%60);
    return hours+'h'+(rest?' '+rest+'m':'');
  }
  // Kept while the page is open, so returning to Search shows the last results.
  var SEARCH={query:'',type:'multi',results:null,key:''};
  async function viewSearch(root){
    var seq=0,timer;
    var grid=el('div',{class:'grid'});
    var status=el('div',{class:'status',role:'status'});
    var query=el('input',{type:'search',class:'searchbox',maxlength:200,placeholder:'Search movies and series','aria-label':'Search movies and series',enterkeyhint:'search',autocomplete:'off'});
    var type=el('select',{'aria-label':'Media type'},[['multi','All'],['movie','Movies'],['series','Series']].map(function(o){return el('option',{value:o[0],text:o[1]})}));
    query.value=SEARCH.query;type.value=SEARCH.type;
    function draw(){
      var found=SEARCH.results||[];
      grid.replaceChildren.apply(grid,found.map(function(i){
        var saved=state.index&&state.index.byKey[i.mediaType+':'+i.tmdbId];
        return tile(i,{badge:saved?'In library':'',onclick:function(){if(i.mediaType==='series')openSeriesPicker(i);else play(i)}});
      }));
      status.textContent=!SEARCH.results?'Type a title to search.':
        found.length?found.length+(found.length===1?' title':' titles')+' · tap a movie to play, or a series to pick an episode':'No titles found.';
    }
    async function run(){
      clearTimeout(timer);
      var text=query.value.trim(),kind=type.value,key=kind+':'+text.toLowerCase();
      SEARCH.query=query.value;SEARCH.type=kind;
      if(text&&key===SEARCH.key&&SEARCH.results){seq++;draw();return}
      var my=++seq;
      SEARCH.results=null;SEARCH.key='';
      if(!text){draw();return}
      status.textContent='Searching…';
      try{
        var r=await api('/metadata/search?query='+encodeURIComponent(text)+'&type='+kind);
        if(my!==seq||!root.isConnected)return;
        SEARCH.results=r.results;SEARCH.key=key;draw();
      }catch(e){
        if(my!==seq)return;
        grid.replaceChildren();status.textContent='Search failed. '+e.message;
      }
    }
    query.oninput=function(){clearTimeout(timer);seq++;timer=setTimeout(run,350)};
    query.onkeydown=function(e){if(e.key==='Enter'){e.preventDefault();run()}};
    type.onchange=run;
    root.replaceChildren(el('div',{class:'page'},el('div',{id:'pairing-banner'}),
      pageIntro('AtlasMedia · Search','Find something to watch','Search every movie and series by title, then play it here or cast it.',el('div',{class:'toolbar'},query,type)),
      grid,status,footnote()));
    run();
    query.focus({preventScroll:true});
    watchPairing();
    libraryIndex().then(function(){if(root.isConnected&&SEARCH.results)draw()}).catch(function(){});
  }
  async function viewLibrary(root){
    var p=el('div',{class:'page'});
    p.append(el('div',{id:'pairing-banner'}));
    var grid=el('div',{class:'grid'});
    var status=el('div',{class:'status',text:'Loading your library…'});
    var query=el('input',{type:'search',class:'searchbox',placeholder:'Search your library','aria-label':'Search your library'});
    var type=el('select',{'aria-label':'Media type'},[['','All'],['movie','Movies'],['series','Series']].map(function(o){return el('option',{value:o[0],text:o[1]})}));
    var items=[];
    function draw(){
      var q=query.value.trim().toLowerCase(),t=type.value;
      var visible=items.filter(function(i){
        if(t&&i.mediaType!==t)return false;
        return !q||String(i.title).toLowerCase().indexOf(q)>=0||String(i.originalTitle||'').toLowerCase().indexOf(q)>=0;
      });
      grid.replaceChildren.apply(grid,visible.slice(0,800).map(function(i){
        return tile(i,{onclick:function(){if(i.mediaType==='series')openSeriesPicker(i);else play(i)}});
      }));
      status.textContent=visible.length?visible.length+' titles · tap a movie to play, or a series to pick an episode':
        items.length?'No titles match.':'Your library is empty. Add titles in the Console or from the AtlasMedia Player.';
    }
    var timer;
    query.oninput=function(){clearTimeout(timer);timer=setTimeout(draw,150)};
    type.onchange=draw;
    p.append(pageIntro('AtlasMedia · Library','Library to cast','Pick a movie to play it, or a series to choose an episode, then press Cast to send the video and subtitles to your Google Cast device.',el('div',{class:'toolbar'},query,type)));
    p.append(grid,status,footnote());
    root.replaceChildren(p);
    watchPairing();
    libraryIndex().then(function(idx){items=idx.items.slice().sort(function(a,b){return String(a.title||'').localeCompare(String(b.title||''))});draw()})
      .catch(function(e){status.textContent=e.message});
  }
  async function viewHistory(root){
    var p=el('div',{class:'page'});
    p.append(el('div',{id:'pairing-banner'}));
    p.append(pageIntro('AtlasMedia · History','History','Your recent viewing from every AtlasMedia player. Pick something to resume or watch again and cast it to your TV.',el('div',{class:'toolbar'},button('Refresh',function(){render()}))));
    var statsHost=el('div',{class:'stat-grid'});
    var grid=el('div',{class:'grid'});
    var status=el('div',{class:'status',text:'Loading history…'});
    p.append(statsHost,grid,status,footnote());
    root.replaceChildren(p);
    watchPairing();
    try{
      var loaded=await Promise.all([api('/history?limit=60'),api('/history/stats?days=30').catch(function(){return null}),libraryIndex().catch(function(){return null})]);
      var entries=loaded[0].items||[],stats=loaded[1],idx=loaded[2];
      if(stats&&stats.totals){
        var t=stats.totals;
        var cards=[
          ['Watched titles',String(t.watchedTargets||0),'last 30 days'],
          ['In progress',String(t.inProgressTargets||0),'resumable'],
          ['Watch time',formatWatchMinutes(t.watchedMinutes||0),'completed playback'],
          ['Events',String(t.events||0),'recorded']
        ];
        statsHost.replaceChildren.apply(statsHost,cards.map(function(c){
          return el('div',{class:'stat'},el('div',{class:'stat-label',text:c[0]}),el('div',{class:'stat-value',text:c[1]}),el('div',{class:'stat-note',text:c[2]}));
        }));
      }
      if(!entries.length){status.textContent='No viewing history yet. Play something and it will appear here.';return}
      var nodes=await Promise.all(entries.map(async function(entry){
        var key=entry.mediaType+':'+entry.tmdbId;
        var d=(idx&&idx.byKey[key])||await details(entry.mediaType,entry.tmdbId).catch(function(){return null});
        if(!d)return null;
        var label=entry.season!=null?'S'+entry.season+' E'+entry.episode:'Movie';
        var stateText=entry.watched?'Watched':entry.progress?'In progress':'Played';
        var when=formatHistoryDate(entry.lastWatchedAt);
        return tile(d,{progress:!entry.watched&&entry.progress?entry.progress:null,badge:entry.watched?'✓':null,
          sub:[label,stateText,entry.plays?entry.plays+(entry.plays===1?' play':' plays'):'',when].filter(Boolean).join(' · '),
          onclick:function(){play(d,entry.season==null?undefined:entry.season,entry.episode==null?undefined:entry.episode)}});
      }));
      var visible=nodes.filter(Boolean);
      grid.replaceChildren.apply(grid,visible);
      status.textContent=visible.length?visible.length+' recent title'+(visible.length===1?'':'s')+' · tap one to play or resume and cast':'No matching titles found.';
    }catch(e){status.textContent=e.message}
  }
  var DISCOVER={type:'movie',catalog:'popular',genre:'',years:'',minRating:'',sort:'match',mood:'',time:'',seasons:'',completion:'',more:false,hideWatched:true,instant:null,cap:'10',keyword:'',region:localStorage.getItem('nemesis.region')||'GR'};
  var DISCOVER_MOODS=[['','Any'],['light','Light'],['exciting','Exciting'],['thoughtful','Thoughtful'],['dark','Dark'],['romantic','Romantic']];
  var MOOD_GENRES={light:['comedy','family','animation'],exciting:['action','adventure','thriller'],thoughtful:['drama','history','documentary','biography'],dark:['crime','horror','mystery','thriller'],romantic:['romance']};
  var DISCOVER_TIMES={movie:[['','Any'],['short','Up to 100 min'],['medium','101–130 min'],['long','Over 130 min']],series:[['','Any'],['short','Up to 30 min'],['medium','31–45 min'],['long','Over 45 min']]};
  var TIME_LIMITS={movie:[100,130],series:[30,45]};
  var DISCOVER_SEASONS=[['','Any'],['1','1 season'],['few','2–3 seasons'],['many','4+ seasons']];
  var DISCOVER_COMPLETION=[['','Any'],['ended','Ended'],['ongoing','Ongoing']];
  var LOCAL_FILTERS=['mood','time','seasons','completion'];
  // Whether a title passes a filter applied in this browser: true, false, or null when its data is missing.
  function discoverPasses(item,key,value){
    if(!value)return true;
    if(key==='mood'){
      var genres=(item.genres||[]).join('&').toLowerCase().split('&').map(function(g){return g.trim()}).filter(Boolean);
      return genres.length?genres.some(function(g){return (MOOD_GENRES[value]||[]).indexOf(g)>=0}):null;
    }
    if(key==='time'){
      var limits=TIME_LIMITS[item.mediaType]||TIME_LIMITS.movie;
      if(!item.runtime)return null;
      return value==='short'?item.runtime<=limits[0]:value==='long'?item.runtime>limits[1]:item.runtime>limits[0]&&item.runtime<=limits[1];
    }
    if(key==='seasons'){
      if(!item.seasons)return null;
      return value==='1'?item.seasons===1:value==='few'?item.seasons>=2&&item.seasons<=3:item.seasons>=4;
    }
    return item.completion?item.completion===value:null;
  }
  // Best match first within each loaded page, so titles on screen never jump when the next page arrives.
  function discoverBestMatch(list){
    return list.slice().sort(function(a,b){return (a.batch||0)-(b.batch||0)||(b.score||0)-(a.score||0)});
  }
  function discoverNeedsDetail(){
    return Boolean(DISCOVER.time||(DISCOVER.type==='series'&&(DISCOVER.seasons||DISCOVER.completion)));
  }
  var DISCOVER_SERVICES={movie:null,series:null};
  function discoverYears(){
    var out=[['','Any']],y=new Date().getFullYear();
    for(var i=0;i<5;i++)out.push(['y'+(y-i),String(y-i)]);
    [2020,2010,2000,1990,1980].forEach(function(v){out.push([String(v),v+'s'])});
    out.push(['old','Before 1980']);
    return out;
  }
  function discoverCatalogs(type){
    var series=type==='series';
    var list=[
      {id:'popular',name:'Popular',group:'',genres:true,years:true,sort:true},
      {id:'trending',name:'Trending this week',group:'',genres:false,years:true,sort:true},
      {id:'recent',name:series?'New series':'New releases',group:'',genres:true,years:false,sort:true},
      {id:'top_rated',name:'Top rated',group:'',genres:true,years:true,sort:true},
      {id:'greek',name:'Greek',group:'',genres:true,years:true,sort:true,instantDefault:true}
    ];
    if(series)list.push({id:'limited',name:'Limited series',group:'',genres:false,years:true,sort:true,episodes:true});
    if(series)list.push({id:'documentaries',name:'Documentaries',group:'Categories',genres:false,years:true,sort:true,instantDefault:true});
    if(series)DISCOVER_THEMES.forEach(function(theme){
      list.push({id:theme[0],name:theme[1],group:'Categories',genres:false,years:true,sort:true,instantDefault:true});
    });
    list.push({id:'custom',name:'Custom category',group:'Categories',genres:false,years:true,sort:true,keyword:true});
    (DISCOVER_SERVICES[type]||[]).forEach(function(service){
      list.push({id:'service-'+service[0],name:service[1],group:'Services · '+DISCOVER.region,genres:true,years:true,sort:true});
    });
    return list;
  }
  // The server order behind "Best match"; the browser ranks the page by score itself.
  function discoverDefaultSort(catalog){
    if(!catalog)return 'popular';
    return catalog.id==='recent'?'newest':catalog.id==='top_rated'?'rating':'popular';
  }
  function discoverCurrent(){
    var list=discoverCatalogs(DISCOVER.type);
    var c=list.filter(function(entry){return entry.id===DISCOVER.catalog})[0];
    if(!c){c=list[0];DISCOVER.catalog=c.id}
    if(!c.genres)DISCOVER.genre='';
    if(!c.years)DISCOVER.years='';
    if(c.sort&&!DISCOVER.sort)DISCOVER.sort='match';
    return c;
  }
  function discoverInstantOn(catalog){
    return DISCOVER.instant===null?Boolean(catalog&&catalog.instantDefault):DISCOVER.instant;
  }
  function discoverFilterDefs(catalog){
    var defs=[];
    if(catalog.genres)defs.push({key:'genre',title:'Genre',options:[['','All']].concat(DISCOVER_GENRES[DISCOVER.type]||[])});
    if(catalog.years)defs.push({key:'years',title:'Year',options:discoverYears()});
    defs.push({key:'minRating',title:'Rating',options:[['','Any'],['6','6+'],['7','7+'],['8','8+']]});
    defs.push({key:'mood',title:'Mood',options:DISCOVER_MOODS});
    defs.push({key:'time',title:DISCOVER.type==='series'?'Episode length':'Time',options:DISCOVER_TIMES[DISCOVER.type]||DISCOVER_TIMES.movie});
    if(DISCOVER.type==='series'){
      defs.push({key:'seasons',title:'Seasons',options:DISCOVER_SEASONS,advanced:true});
      defs.push({key:'completion',title:'Completion',options:DISCOVER_COMPLETION,advanced:true});
    }
    if(catalog.sort)defs.push({key:'sort',title:'Sort',options:[['match','Best match'],['popular','Popular'],['rating','Highest rated'],['newest','Newest'],['oldest','Oldest']]});
    if(catalog.episodes)defs.push({key:'cap',title:'Episodes',options:[['10','Up to 10 episodes'],['6','Up to 6 episodes'],['8','Up to 8 episodes'],['12','Up to 12 episodes'],['15','Up to 15 episodes']],fixed:true});
    return defs;
  }
  function discoverOptionLabel(options,value){
    var found=options.filter(function(opt){return opt[0]===value})[0];
    return (found||options[0])[1];
  }
  function discoverActiveFilters(catalog){
    var defs=discoverFilterDefs(catalog).filter(function(def){return !def.fixed&&def.key!=='sort'&&DISCOVER[def.key]!==''});
    if(catalog.sort&&DISCOVER.sort!=='match')defs.push({key:'sort'});
    return defs;
  }
  async function ensureDiscoverServices(type){
    if(DISCOVER_SERVICES[type])return;
    try{
      var r=await api('/metadata/discover?catalog=services&type='+type+'&region='+encodeURIComponent(DISCOVER.region));
      DISCOVER_SERVICES[type]=Array.isArray(r.services)?r.services:[];
    }catch(e){DISCOVER_SERVICES[type]=[]}
  }
  async function viewDiscover(root){
    var p=el('div',{class:'page'});
    p.append(el('div',{id:'pairing-banner'}));
    var typeRow=el('div',{class:'chips'});
    var catalogRow=el('div',{class:'chips catalog-strip'});
    var filterRow=el('div',{class:'chips filter-strip'});
    var extraRow=el('div',{class:'toolbar',style:'margin:0'});
    var keywordInput=el('input',{type:'text',class:'discover-keyword',maxlength:60,placeholder:'Category keyword','aria-label':'Category keyword'});
    var grid=el('div',{class:'grid'});
    var status=el('div',{class:'status',text:'Loading Discover…'});
    var more=button('Load more',function(){loadPage(false)});
    var moreWrap=el('div',{style:'margin:26px 0;text-align:center'},more);
    more.hidden=true;
    var bar=el('section',{class:'discover-bar','aria-label':'Discover filters'},typeRow,catalogRow,filterRow,extraRow);
    p.append(pageIntro('AtlasMedia · Discover','Discover','Browse movies and series with the same catalogs and filters as AtlasMedia Player: catalog, genre, year, rating, mood, time, seasons, completion, best match, hide watched, sort and instant links.',null),bar,grid,status,moreWrap,footnote());
    root.replaceChildren(p);
    watchPairing();
    var results=[],page=1,pages=1,seq=0,loading=false,instantCache={};
    var history='ok',detailLoaded=false,autoLoads=0;

    function openFilter(def){
      var sheet=el('div',{class:'filter-options'},def.options.map(function(opt){
        var chosen=opt[0]===DISCOVER[def.key];
        return el('button',{class:'opt',type:'button','aria-pressed':String(chosen),onclick:function(){
          var previous=DISCOVER[def.key];
          if(previous===opt[0]){closeModal();return}
          DISCOVER[def.key]=opt[0];closeModal();autoLoads=0;drawFilters();
          var c=discoverCurrent();
          var sameOrder=def.key==='sort'&&[previous,opt[0]].every(function(v){return v==='match'||v===''||v===discoverDefaultSort(c)});
          // Filters applied in the browser reuse what is loaded; episode lengths can only be answered with detail.
          var local=sameOrder||def.key==='mood'||(LOCAL_FILTERS.indexOf(def.key)>=0&&!(opt[0]&&!detailLoaded));
          if(local)drawResults();else loadPage(true);
        }},el('span',{class:'opt-check',text:chosen?'✓':''}),el('span',{text:opt[1]}));
      }));
      openModal(el('div',null,modalHeader(def.title,'Choose '+def.title),el('div',{class:'modal-body'},sheet)),{dismissible:true});
    }
    function selectCatalog(id){
      var c=discoverCurrent();
      DISCOVER.catalog=id;DISCOVER.genre='';DISCOVER.years='';DISCOVER.instant=null;autoLoads=0;
      DISCOVER.sort='match';
      if(c&&c.episodes&&!DISCOVER.cap)DISCOVER.cap='10';
      drawFilters();loadPage(true);
    }
    async function selectType(type){
      if(DISCOVER.type===type)return;
      DISCOVER.type=type;DISCOVER.genre='';DISCOVER.years='';DISCOVER.instant=null;autoLoads=0;
      DISCOVER.seasons='';DISCOVER.completion='';DISCOVER.time='';
      await ensureDiscoverServices(type);
      var list=discoverCatalogs(type);
      var keep=list.filter(function(entry){return entry.id===DISCOVER.catalog})[0];
      DISCOVER.catalog=keep?keep.id:'popular';
      DISCOVER.sort='match';
      drawFilters();loadPage(true);
    }
    function drawFilters(){
      var c=discoverCurrent();
      typeRow.replaceChildren.apply(typeRow,[['movie','Movies'],['series','Series']].map(function(item){
        return el('button',{class:'chip'+(DISCOVER.type===item[0]?' on':''),type:'button','aria-pressed':String(DISCOVER.type===item[0]),onclick:function(){selectType(item[0])}},item[1]);
      }));
      var defs=discoverCatalogs(DISCOVER.type);
      var groups=[];
      defs.forEach(function(d){var g=d.group||'';if(groups.indexOf(g)<0)groups.push(g)});
      catalogRow.replaceChildren.apply(catalogRow,groups.map(function(group){
        var nodes=[];
        if(group)nodes.push(el('span',{class:'chip-group',text:group}));
        defs.filter(function(d){return (d.group||'')===group}).forEach(function(d){
          nodes.push(el('button',{class:'chip'+(d.id===DISCOVER.catalog?' on':''),type:'button','aria-pressed':String(d.id===DISCOVER.catalog),onclick:function(){selectCatalog(d.id)}},d.name));
        });
        return el('div',{class:'catalog-group'},nodes);
      }));
      var pills=discoverFilterDefs(c).filter(function(def){return !def.advanced||DISCOVER.more}).map(function(def){
        var value=DISCOVER[def.key]||'';
        var on=!def.fixed&&(def.key==='sort'?value!=='match':value!=='');
        return el('button',{class:'filter-pill'+(on?' on':''),type:'button',onclick:function(){openFilter(def)}},
          el('span',{class:'pill-k',text:def.title}),el('b',{text:discoverOptionLabel(def.options,value)}),el('span',{class:'pill-caret',html:'▾'}));
      });
      if(DISCOVER.type==='series')pills.push(el('button',{class:'chip more-pill',type:'button','aria-expanded':String(DISCOVER.more),onclick:function(){DISCOVER.more=!DISCOVER.more;drawFilters()}},DISCOVER.more?'Fewer filters':'More filters'));
      pills.push(el('button',{class:'chip watched-pill'+(DISCOVER.hideWatched?' on':''),type:'button','aria-pressed':String(DISCOVER.hideWatched),onclick:function(){
        DISCOVER.hideWatched=!DISCOVER.hideWatched;autoLoads=0;drawFilters();
        if(results.length)drawResults();else loadPage(true);
      }},'Hide watched'));
      var instant=discoverInstantOn(c);
      pills.push(el('button',{class:'chip instant-pill'+(instant?' on':''),type:'button','aria-pressed':String(instant),onclick:function(){DISCOVER.instant=!instant;autoLoads=0;drawFilters();loadPage(true);}},'⚡ Instant only'));
      if(discoverActiveFilters(c).length)pills.push(el('button',{class:'chip clear-pill',type:'button',onclick:function(){
        DISCOVER.genre='';DISCOVER.years='';DISCOVER.minRating='';DISCOVER.sort='match';DISCOVER.mood='';DISCOVER.time='';DISCOVER.seasons='';DISCOVER.completion='';autoLoads=0;drawFilters();loadPage(true);
      }},'Clear filters'));
      filterRow.replaceChildren.apply(filterRow,pills);
      if(c.keyword){
        keywordInput.value=DISCOVER.keyword;
        keywordInput.onkeydown=function(e){if(e.key==='Enter'){DISCOVER.keyword=keywordInput.value.trim();loadPage(true)}};
        extraRow.replaceChildren(el('span',{class:'meta',text:'Category keyword'}),keywordInput,button('Apply',function(){DISCOVER.keyword=keywordInput.value.trim();loadPage(true)}));
        extraRow.hidden=false;
      }else{extraRow.replaceChildren();extraRow.hidden=true}
    }
    function discoverShown(){
      var instant=discoverInstantOn(discoverCurrent());
      var list=results.filter(function(entry){return !instant||instantCache[entry.mediaType+':'+entry.tmdbId]===true});
      if(DISCOVER.sort==='match')list=discoverBestMatch(list);
      if(DISCOVER.hideWatched)list=list.filter(function(entry){return !entry.watched});
      list=list.filter(function(entry){return LOCAL_FILTERS.every(function(key){return discoverPasses(entry,key,DISCOVER[key])===true})});
      return list;
    }
    function drawResults(){
      var instant=discoverInstantOn(discoverCurrent());
      var shown=discoverShown();
      grid.replaceChildren.apply(grid,shown.map(function(entry){
        var why=DISCOVER.sort==='match'&&entry.similarTo?'Similar to '+entry.similarTo+(entry.sharedGenres&&entry.sharedGenres.length?' · '+entry.sharedGenres.join(', '):''):'';
        return tile(entry,{why:why,onclick:function(){if(entry.mediaType==='series')openSeriesPicker(entry);else play(entry)}});
      }));
      more.hidden=page>=pages;
      var unknown=results.filter(function(entry){return LOCAL_FILTERS.some(function(key){return discoverPasses(entry,key,DISCOVER[key])===null})}).length;
      var msg;
      if(!shown.length)msg=loading?'Loading Discover…':(instant&&results.length?'No instant titles on this page. Try Load more or turn off Instant only.':results.length?'No titles match these filters.':'No titles found.');
      else msg=shown.length+' title'+(shown.length===1?'':'s')+' shown'+(results.length>shown.length?' of '+results.length+' loaded':'')+(pages>1?' · page '+page+' of '+pages:'');
      if(unknown)msg+=' · Titles left out for missing data: '+unknown;
      if(DISCOVER.sort==='match'&&history!=='ok')msg+=' · Finish a movie or episode to get best matches. Showing catalog order.';
      status.textContent=msg;
      // Narrowed grid: keep it useful by fetching a few more pages on its own.
      var narrowed=instant||DISCOVER.hideWatched||LOCAL_FILTERS.some(function(key){return DISCOVER[key]});
      if(narrowed&&!loading&&page<pages&&shown.length<12&&autoLoads<4){autoLoads++;loadPage(false,true)}
    }
    async function loadPage(reset,automatic){
      if(reset){seq++;results=[];page=1;pages=1;grid.replaceChildren();more.hidden=true;loading=false;autoLoads=0}
      else if(!automatic){autoLoads=0}
      if(loading)return;
      var my=seq;
      var c=discoverCurrent();
      var nextPage=reset?1:page+1;
      if(c.keyword&&!DISCOVER.keyword.trim()){status.textContent='Enter a keyword for the custom category.';loading=false;return}
      var detail=discoverNeedsDetail();
      if(reset)detailLoaded=detail;
      var srvSort=DISCOVER.sort==='match'?discoverDefaultSort(c):DISCOVER.sort;
      var q=new URLSearchParams({type:DISCOVER.type,catalog:DISCOVER.catalog,page:String(nextPage),region:DISCOVER.region});
      if(DISCOVER.genre)q.set('genre',DISCOVER.genre);
      if(DISCOVER.years&&c.years)q.set('years',DISCOVER.years);
      if(DISCOVER.minRating)q.set('minRating',DISCOVER.minRating);
      if(srvSort)q.set('sort',srvSort);
      if(c.episodes)q.set('cap',DISCOVER.cap);
      if(c.keyword)q.set('keyword',DISCOVER.keyword.trim());
      if(detail)q.set('detail','1');
      loading=true;
      status.textContent='Loading Discover…';
      var items=[];
      try{
        var r=await api('/metadata/discover?'+q);
        if(!bar.isConnected||my!==seq)return;
        history=typeof r.history==='string'?r.history:'ok';
        items=(Array.isArray(r.results)?r.results:[]).map(function(entry){return Object.assign({},entry,{batch:nextPage})});
        var instant=discoverInstantOn(c);
        if(instant&&items.length){
          for(var i=0;i<items.length;i+=3){
            var batch=items.slice(i,i+3);
            status.textContent='Checking instant links… '+Math.min(i+3,items.length)+' / '+items.length;
            await Promise.all(batch.map(async function(entry){
              var key=entry.mediaType+':'+entry.tmdbId;
              if(instantCache[key]!==undefined)return;
              try{
                var check=await api('/web/play/discover-'+entry.mediaType+'-'+entry.tmdbId+'?availability=1',{method:'POST',body:{season:1,episode:1}});
                instantCache[key]=typeof check.instant==='boolean'?check.instant:false;
              }catch(err){instantCache[key]=false}
            }));
            if(!bar.isConnected||my!==seq)return;
          }
        }
        var seen={};
        results.forEach(function(entry){seen[entry.mediaType+':'+entry.tmdbId]=true});
        items.forEach(function(entry){var key=entry.mediaType+':'+entry.tmdbId;if(seen[key])return;seen[key]=true;results.push(entry)});
        page=nextPage;pages=Number(r.pages)||1;
      }catch(e){
        if(my===seq){loading=false;status.textContent=e.message;more.hidden=true}
        return;
      }
      if(my!==seq)return;
      loading=false;
      drawResults();
    }
    ensureDiscoverServices(DISCOVER.type).then(function(){drawFilters();loadPage(true)});
  }

  async function viewHome(root){
    var p=el('div',{class:'page'});
    p.append(el('div',{id:'pairing-banner'}));
    var name=state.me&&state.me.profile?state.me.profile.name:'';
    p.append(pageIntro('AtlasMedia · Cast & Remote',name?'Welcome back, '+name:'Your phone is the remote.','Pick something to watch, press Cast, and the video, subtitles, intro skipping and remote follow it to your Google Cast device.',
      el('div',{class:'toolbar'},
        button('Open stream or URL',function(){playMedia(null)}),
        button('Open library',function(){navigate('library')}),
        button('Refresh',function(){state.index=null;render()}))));
    p.append(episodeSection());
    p.append(footnote());
    root.replaceChildren(p);
    watchPairing();
  }

  var pairingTimer=null;
  function watchPairing(){
    clearInterval(pairingTimer);
    var tick=async function(){
      var host=document.getElementById('pairing-banner');
      if(!host){clearInterval(pairingTimer);return}
      if(host.dataset.busy)return;
      var r;try{r=await api('/auth/device/pending')}catch(e){return}
      host.replaceChildren.apply(host,((r&&r.devices)||[]).map(function(device){
        var label=(device.deviceName||'A device')+(device.platform?' ('+device.platform+')':'');
        return el('div',{class:'banner toolbar'},el('span',{style:'flex:1',text:label+' wants to pair with '+device.profileName+'’s library. Check that it shows the code '+device.userCode+'.'}),
          approve('Approve',false),device.ownProfile?null:approve('Use my library',true));
        function approve(text,own){
          return el('button',{class:'btn small'+(own?'':' primary'),type:'button',onclick:async function(){
            host.dataset.busy='1';
            try{var done=await api('/auth/device/approve',{method:'POST',body:{userCode:device.userCode,ownProfile:own}});toast(label+' is paired with '+done.profileName+'’s library.')}
            catch(e){toast(e.message,'error')}
            delete host.dataset.busy;tick();
          }},text);
        }
      }));
    };
    tick();pairingTimer=setInterval(tick,5000);
  }

  function shell(){
    var menu=el('nav',{class:'menu','aria-label':'Player pages'},
      [['home','Home'],['discover','Discover'],['search','Search'],['library','Library'],['history','History']].map(function(item){
        return el('a',{class:'menu-link',href:'#/'+item[0],'data-view':item[0],text:item[1]});
      }),
      el('a',{class:'menu-link system',href:PREFIX+'/console',title:'Open the AtlasMedia Server Console',text:'System'}));
    var header=el('header',{class:'topbar'},
      el('div',{class:'brand'},
        el('div',{class:'brand-badge'},el('img',{src:BRAND_ICON,alt:'AtlasMedia'})),
        el('div',null,el('div',{class:'brand-name',text:'AtlasMedia'}),el('div',{class:'brand-sub',text:'Cast & Remote'}))),
      menu);
    app.replaceChildren(header,el('main',{id:'view'}));
  }
  function render(){
    var view=document.getElementById('view');
    if(!view)return;
    currentView=viewFromLocation();
    document.querySelectorAll('.menu-link[data-view]').forEach(function(a){
      var on=a.dataset.view===currentView;
      a.classList.toggle('active',on);
      if(on)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');
    });
    window.scrollTo(0,0);
    var content=el('div');
    view.replaceChildren(content);
    var fn=currentView==='discover'?viewDiscover:currentView==='search'?viewSearch:currentView==='library'?viewLibrary:currentView==='history'?viewHistory:viewHome;
    fn(content).catch(function(e){
      content.replaceChildren(el('div',{class:'status',text:e.message||'Unable to load this page.'}));
    });
  }
  window.addEventListener('hashchange',function(){state.dirty=false;closeModal();render()});

  function renderLogin(){
    app.replaceChildren(el('div',{class:'login'},el('div',{class:'card'},
      el('div',{class:'brand-lockup'},
        el('div',{class:'brand-badge'},el('img',{src:BRAND_ICON,alt:'AtlasMedia'})),
        el('div',null,el('h1',{text:'AtlasMedia'}),el('p',{class:'brand-tag',text:'Your phone is the remote.'}))),
      el('p',{class:'meta',text:'Open this page from the AtlasMedia panel in Home Assistant to sign in automatically, or pair this browser with a code approved on a signed-in device.'}),
      pairBrowser())));
  }
  async function start(){
    state.me=await api('/auth/me');
    shell();
    render();
  }
  async function boot(){
    if(!state.token&&!(PREFIX||window.parent!==window ? await ingress() : false)){renderLogin();return}
    try{await start()}
    catch(e){
      saveTokens('','');
      if(e.status===401&&await ingress()){try{await start();return}catch(x){}}
      renderLogin();
    }
  }
  boot();
})();
`;

export function renderApp(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark">
<meta name="theme-color" content="#07050d">
<meta name="referrer" content="no-referrer"><title>AtlasMedia</title>
<link rel="icon" href="${BRAND_ICON}">
<style>${APP_CSS}${PLAYER_EXTRA_CSS}</style>
</head>
<body>
<div id="app"><div class="login"><div class="meta">Loading…</div></div></div>
<div id="toasts" class="toasts"></div>
<div id="modal-root"></div>
<script src="./hls.min.js"></script><script src="./dash.min.js"></script><script>${APP_JS}</script>
</body>
</html>`;
}
