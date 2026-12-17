/**
 * AtlasMedia Player for the browser: the page Home Assistant opens in its
 * sidebar panel (ingress) and on dashboard buttons.
 *
 * Same rules as the console: one HTML document with inline CSS and JS, no
 * build step, `textContent` for all title data. Playback reuses the console's
 * web player (PLAYER), which streams through /api/web/play and the server's
 * HLS conversion. Admin tools stay in the console at ./console.
 */
import { genres } from '../metadata/catalogs.js';
import { PLAYER, PLAYER_EXTRA_CSS } from './player.js';
import { BRAND_ICON } from './brand.js';

/** Routes that open the player on a given page (also used by HA dashboard buttons). */
export const PLAYER_ROUTES = ['home', 'discover', 'search', 'library'] as const;

const APP_CSS = String.raw`
:root{--bg:#07050d;--bg2:#100a1e;--card:#1a1230;--panel:rgba(22,15,40,.56);--panel-2:rgba(32,22,58,.56);--line:rgba(255,255,255,.11);--text:#f8f5ff;--muted:#a89cc4;
  --accent:#c6abff;--accent-2:#e8ddff;--blue:#6c46e8;--ok:#63e6b0;--danger:#ff8d96;--warn:#ffb454;--rail:96px;--shadow:0 28px 80px rgba(0,0,0,.55);--glass:rgba(20,13,38,.56);--glass-border:rgba(255,255,255,.13);--radius:20px}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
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
.rail{position:fixed;inset:0 auto 0 0;width:var(--rail);background:rgba(11,7,22,.58);-webkit-backdrop-filter:blur(26px) saturate(150%);backdrop-filter:blur(26px) saturate(150%);border-right:1px solid var(--glass-border);display:flex;flex-direction:column;align-items:center;padding:20px 0;gap:8px;z-index:20;box-shadow:12px 0 40px rgba(0,0,0,.22)}
.rail .logo{width:50px;height:50px;border-radius:16px;background:rgba(255,255,255,.07);border:1px solid var(--glass-border);display:grid;place-items:center;margin-bottom:14px;box-shadow:0 10px 26px rgba(0,0,0,.35),inset 0 1px 0 rgba(255,255,255,.16);overflow:hidden}
.rail .logo img{width:100%;height:100%;object-fit:cover}
.rail a{width:76px;padding:10px 0;border-radius:16px;display:flex;flex-direction:column;align-items:center;gap:4px;color:var(--muted);font-size:11px;font-weight:600;letter-spacing:.02em;transition:background .18s ease,color .18s ease,transform .18s ease}
.rail a svg{width:23px;height:23px;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}
.rail a:hover{background:rgba(255,255,255,.07);color:var(--text)}
.rail a.active{background:linear-gradient(145deg,rgba(124,90,255,.92),rgba(85,55,190,.86));color:#fff;box-shadow:0 10px 26px rgba(90,56,205,.42),inset 0 1px 0 rgba(255,255,255,.22)}
.rail .spacer{flex:1}
main{margin-left:var(--rail);min-height:100dvh}
.page{padding:34px 40px 70px;max-width:1520px;margin:0 auto}
h1{font-size:clamp(26px,3vw,36px);line-height:1.12;margin:0 0 20px;letter-spacing:-.035em;font-weight:750}
h2.row-title{font-size:19px;margin:30px 0 14px;letter-spacing:-.02em;font-weight:700}
.meta{color:var(--muted);font-size:13px}
.page-title{margin:0 0 22px}
.eyebrow{display:inline-flex;align-items:center;gap:8px;margin-bottom:7px;color:var(--accent);font-size:11px;font-weight:750;letter-spacing:.2em;text-transform:uppercase}
.page-title h1{margin:0}
.banner{background:rgba(64,42,112,.42);-webkit-backdrop-filter:blur(18px);backdrop-filter:blur(18px);border:1px solid rgba(198,171,255,.22);border-radius:18px;padding:14px 18px;margin:0 0 18px;box-shadow:0 12px 30px rgba(0,0,0,.18)}
.welcome{display:flex;align-items:center;gap:20px;flex-wrap:wrap;padding:22px 24px;margin-bottom:22px;border-radius:28px;background:linear-gradient(135deg,rgba(38,24,70,.6),rgba(16,10,30,.42));border:1px solid var(--glass-border);-webkit-backdrop-filter:blur(24px) saturate(140%);backdrop-filter:blur(24px) saturate(140%);box-shadow:0 24px 60px rgba(0,0,0,.25),inset 0 1px 0 rgba(255,255,255,.1)}
.welcome .brand-badge{width:66px;height:66px;border-radius:20px;overflow:hidden;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.06);box-shadow:0 14px 30px rgba(0,0,0,.32);flex:none}
.welcome .brand-badge img{width:100%;height:100%;object-fit:cover}
.welcome .welcome-copy{flex:1;min-width:220px}
.welcome h1{margin:0 0 6px;font-size:clamp(26px,3.4vw,40px);letter-spacing:-.04em}
.welcome .toolbar{margin:14px 0 0}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:42px;padding:10px 18px;border-radius:999px;border:1px solid var(--glass-border);background:rgba(255,255,255,.075);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);font-weight:650;font-size:14px;cursor:pointer;color:var(--text);transition:background .16s ease,border-color .16s ease,transform .16s ease,box-shadow .16s ease;-webkit-tap-highlight-color:transparent}
.btn:hover{background:rgba(255,255,255,.13);border-color:rgba(255,255,255,.22)}
.btn:active{transform:scale(.97)}
.btn:disabled{opacity:.45;cursor:not-allowed}
.btn.primary{background:linear-gradient(145deg,#fff,#ddccff);color:#160f2a;border-color:rgba(255,255,255,.7);box-shadow:0 10px 28px rgba(180,150,255,.28)}
.btn.primary:hover{background:linear-gradient(145deg,#fff,#efe6ff)}
.btn.ghost{background:rgba(255,255,255,.04);border-color:transparent}
.btn.ghost:hover{background:rgba(255,255,255,.1)}
.btn.small{min-height:34px;padding:6px 13px;font-size:12px}
.chips{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px}
.chip{padding:8px 15px;border-radius:999px;border:1px solid var(--glass-border);background:rgba(255,255,255,.055);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);cursor:pointer;color:var(--muted);font-size:13px;font-weight:600;transition:all .16s ease}
.chip:hover{color:var(--text);background:rgba(255,255,255,.1)}
.chip.on{background:linear-gradient(145deg,#fff,#dbc9ff);color:#170f2c;border-color:transparent;font-weight:750;box-shadow:0 8px 22px rgba(170,140,255,.26)}
select,input[type=search],input[type=text],input[type=number],input[type=url],input[type=password],textarea{background:rgba(255,255,255,.065);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);border:1px solid var(--glass-border);border-radius:14px;padding:11px 14px;color:var(--text);outline:none;transition:border-color .16s ease,background .16s ease,box-shadow .16s ease}
select:focus,input:focus,textarea:focus{border-color:rgba(198,171,255,.55);background:rgba(255,255,255,.09);box-shadow:0 0 0 4px rgba(150,114,255,.14)}
select option{background:#171024;color:var(--text)}
input::placeholder,textarea::placeholder{color:rgba(200,188,224,.55)}
.searchbox{width:100%;max-width:680px;font-size:20px;padding:17px 22px!important;border-radius:22px!important;margin-bottom:18px!important;background:rgba(255,255,255,.07)!important;border-color:rgba(255,255,255,.15)!important;box-shadow:0 18px 44px rgba(0,0,0,.25)}
.row{display:flex;gap:16px;overflow-x:auto;padding:4px 2px 12px;scroll-snap-type:x proximity;scrollbar-width:thin;scrollbar-color:rgba(255,255,255,.18) transparent}
.row .tile{width:152px;flex:none;scroll-snap-align:start}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(152px,1fr));gap:22px 16px}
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
.wide .poster{aspect-ratio:16/9;border-radius:20px}
.row .tile.wide{width:264px}
.status{color:var(--muted);padding:22px 0}
.credit{display:flex;gap:14px;align-items:center;flex-wrap:wrap;margin-top:52px;padding:18px 20px;border:1px solid var(--glass-border);border-radius:20px;background:rgba(255,255,255,.035);-webkit-backdrop-filter:blur(16px);backdrop-filter:blur(16px);color:var(--muted);font-size:12px}
.hero{position:relative;min-height:62vh;display:flex;align-items:flex-end;background:#080510;margin:18px 22px 0;border-radius:32px;overflow:hidden;border:1px solid var(--glass-border);box-shadow:0 30px 80px rgba(0,0,0,.38);isolation:isolate}
.hero .bg{position:absolute;inset:0;background-size:cover;background-position:center top;opacity:.62;transform:scale(1.02)}
.hero .bg::after{content:"";position:absolute;inset:0;background:linear-gradient(0deg,rgba(7,5,13,.96) 2%,rgba(7,5,13,.48) 48%,rgba(7,5,13,.08)),linear-gradient(90deg,rgba(7,5,13,.9) 0%,rgba(7,5,13,.35) 48%,transparent 72%)}
.hero .info{position:relative;padding:42px 44px;max-width:840px}
.hero h1{font-size:clamp(34px,5vw,58px);margin:0 0 10px;letter-spacing:-.045em;text-shadow:0 4px 22px rgba(0,0,0,.4)}
.hero .facts{display:inline-flex;flex-wrap:wrap;gap:8px;padding:7px 12px;border-radius:999px;border:1px solid rgba(255,255,255,.14);background:rgba(12,7,24,.42);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);color:#d9cff0;margin-bottom:14px;font-size:13px;font-weight:600}
.hero p{color:#e1d8f2;max-width:690px;font-size:16px;line-height:1.6;text-shadow:0 2px 12px rgba(0,0,0,.35)}
.actions{display:flex;gap:10px;flex-wrap:wrap;margin-top:18px}
.back{position:absolute;top:18px;left:18px;z-index:3}
.episodes{display:flex;flex-direction:column;gap:12px;max-width:1000px}
.ep{display:flex;gap:18px;align-items:center;background:rgba(255,255,255,.045);-webkit-backdrop-filter:blur(18px);backdrop-filter:blur(18px);border:1px solid var(--glass-border);border-radius:20px;padding:11px;cursor:pointer;text-align:left;color:inherit;transition:background .16s ease,transform .16s ease,border-color .16s ease;box-shadow:0 8px 24px rgba(0,0,0,.14)}
.ep:hover,.ep:focus-visible{background:rgba(255,255,255,.09);border-color:rgba(198,171,255,.3);transform:translateY(-1px)}
.ep:disabled{opacity:.5;cursor:not-allowed;transform:none}
.ep .still{width:190px;aspect-ratio:16/9;border-radius:13px;overflow:hidden;background:var(--card);flex:none;position:relative}
.ep .still img{width:100%;height:100%;object-fit:cover}
.ep .still .prog{position:absolute;left:0;right:0;bottom:0;height:4px;background:rgba(255,255,255,.25)}
.ep .still .prog i{display:block;height:100%;background:var(--accent)}
.ep .t{font-weight:700;letter-spacing:-.01em}
.ep .d{font-size:13px;color:var(--muted);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;margin-top:3px}
.ep .w{margin-left:auto;color:var(--ok);font-size:12px;font-weight:650;padding:5px 10px;border-radius:999px;background:rgba(99,230,176,.1);border:1px solid rgba(99,230,176,.2);flex:none}
.cast{display:flex;gap:14px;overflow-x:auto;padding-bottom:6px}
.cast>div{width:100px;flex:none;font-size:12px}
.cast img,.cast .ph{width:100px;height:100px;border-radius:50%;object-fit:cover;background:var(--card);border:1px solid var(--glass-border);margin-bottom:6px;box-shadow:0 10px 24px rgba(0,0,0,.28)}
.login{min-height:100dvh;display:grid;place-items:center;padding:24px;position:relative}
.login:before{content:"";position:absolute;width:520px;height:520px;border-radius:50%;background:radial-gradient(circle,rgba(124,90,255,.32),transparent 65%);top:-160px;left:50%;transform:translateX(-50%);pointer-events:none}
.login .card{position:relative;width:100%;max-width:460px;background:linear-gradient(160deg,rgba(36,23,66,.62),rgba(12,8,24,.66));-webkit-backdrop-filter:blur(34px) saturate(160%);backdrop-filter:blur(34px) saturate(160%);border:1px solid rgba(255,255,255,.16);border-radius:32px;padding:34px;box-shadow:0 34px 100px rgba(0,0,0,.55),inset 0 1px 0 rgba(255,255,255,.12)}
.brand-lockup{display:flex;align-items:center;gap:16px;margin-bottom:16px}
.brand-lockup .brand-badge{width:62px;height:62px;border-radius:20px;overflow:hidden;flex:none;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.06);box-shadow:0 14px 30px rgba(0,0,0,.32)}
.brand-lockup .brand-badge img{width:100%;height:100%;object-fit:cover}
.brand-lockup .brand-logo{width:190px;max-width:58%;height:auto;object-fit:contain;filter:drop-shadow(0 10px 22px rgba(0,0,0,.28))}
.brand-lockup h1{margin:0;font-size:28px}
.brand-tag{color:var(--muted);font-size:13px;margin:2px 0 0}
.field{display:flex;flex-direction:column;gap:6px;margin:10px 0}
.toolbar{display:flex;gap:9px;flex-wrap:wrap;align-items:center;margin:10px 0}
.check{display:inline-flex;gap:6px;align-items:center}
details{margin:8px 0}
summary{cursor:pointer;color:var(--muted);font-size:13px;font-weight:600}
details[open]>summary{color:var(--text)}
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
  :root{--rail:0px}
  .rail{inset:auto 0 0 0;width:auto;height:66px;flex-direction:row;justify-content:space-around;padding:0 6px calc(env(safe-area-inset-bottom)*.2);border-right:0;border-top:1px solid var(--glass-border);background:rgba(11,7,22,.72);box-shadow:0 -12px 40px rgba(0,0,0,.28)}
  .rail .logo,.rail .spacer{display:none}
  .rail a{width:auto;flex:1;padding:7px 0;font-size:10px}
  .rail a svg{width:22px;height:22px}
  main{padding-bottom:78px}
  .page{padding:20px 16px 46px}
  .grid{grid-template-columns:repeat(auto-fill,minmax(116px,1fr));gap:18px 12px}
  .row .tile{width:122px}
  .row .tile.wide{width:228px}
  .welcome{padding:18px;border-radius:24px;gap:14px}
  .welcome .brand-badge{width:52px;height:52px;border-radius:16px}
  .hero{margin:10px 12px 0;border-radius:24px;min-height:56vh}
  .hero h1{font-size:32px}
  .hero .info{padding:24px 18px}
  .ep{padding:9px;border-radius:16px;gap:12px}
  .ep .still{width:124px}
  .modal-backdrop{padding:10px}
  .modal{border-radius:24px;max-height:calc(100dvh - 20px)}
  .modal-body{padding:14px}
  .login .card{padding:26px 20px;border-radius:26px}
  .brand-lockup{flex-direction:column;align-items:flex-start;gap:8px}
  .brand-lockup .brand-logo{width:200px;max-width:100%}
}
`;

const ICONS: Record<string, string> = {
  home: '<path d="m3 11 9-8 9 8v10H3zM9 21v-7h6v7"/>',
  discover: '<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>',
  library: '<rect x="3" y="4" width="5" height="16" rx="1"/><rect x="10" y="4" width="5" height="16" rx="1"/><path d="M17.5 4.8l3 .8-3.6 14.2-3-.8z"/>',
  console: '<rect x="3" y="4" width="18" height="14" rx="2"/><path d="M7 9l3 2.5L7 14M12 14h5"/>',
};

const APP_JS = String.raw`
'use strict';
(function(){
  var TOKEN_KEY='nemesis.access',REFRESH_KEY='nemesis.refresh';
  var app=document.getElementById('app'),modalRoot=document.getElementById('modal-root'),toastRoot=document.getElementById('toasts');
  var ROUTES=${JSON.stringify(PLAYER_ROUTES)};
  var BRAND_ICON=${JSON.stringify(BRAND_ICON)};
  var state={token:localStorage.getItem(TOKEN_KEY)||'',refresh:localStorage.getItem(REFRESH_KEY)||'',me:null,libraryId:null,libraries:[],index:null,dirty:false};
  // Base path: '' on the LAN, /api/hassio_ingress/<token> inside Home Assistant.
  // A trailing page name (dashboard deep link such as /discover) is not part of it.
  var START=null;
  var PREFIX=(function(){
    var parts=(location.pathname||'/').split('/');
    var last=parts[parts.length-1];
    if(last==='web-player'){START='home';parts.pop()}
    else if(ROUTES.indexOf(last)>=0){START=last;parts.pop()}
    else if(last==='')parts.pop();
    // Inside the Home Assistant panel the page runs in a same-origin iframe whose
    // address never changes; a dashboard button that opens
    // /hassio/ingress/<slug>/discover leaves the page name in the outer address.
    if(!START){
      try{
        var outer=window.parent!==window?window.parent.location.pathname.split('/'):[];
        var page=outer[outer.length-1];
        if(outer.indexOf('ingress')>=0&&ROUTES.indexOf(page)>=0)START=page;
      }catch(e){}
    }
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
  // Home Assistant has already signed the user in: trade that for an AtlasMedia session.
  async function ingress(){
    try{
      var r=await fetch(apiUrl('/auth/ingress'),{method:'POST',headers:{'X-Nemesis-Ingress':'1'}});
      if(!r.ok)return false;
      var d=await r.json();
      if(!d||!d.accessToken)return false;
      saveTokens(d.accessToken,d.refreshToken);return true;
    }catch(e){return false}
  }
  function closeModal(){modalRoot.replaceChildren();document.removeEventListener('keydown',onEscape);if(state.dirty){state.dirty=false;render()}}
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
  function navigate(view){location.hash='#/'+view}
  async function afterLogin(){await start()}
  async function loadLibraries(){
    var result=await api('/libraries');
    state.libraries=result.libraries;
    if(!state.libraries.some(function(l){return l.id===state.libraryId})){
      var preferred=state.libraries.filter(function(l){return l.isDefault})[0]||state.libraries[0];
      state.libraryId=preferred?preferred.id:null;state.index=null;
    }
  }
  function posterCard(item){return tile(item)}
  function openItem(){}

  // The console's web player: streams, subtitles, intro skip, progress sync.
  ${PLAYER}

  // ------------------------------------------------------------------ library index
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

  // ------------------------------------------------------------------ building blocks
  function tile(entry,opts){
    opts=opts||{};
    var poster=opts.wide?(entry.background||entry.backdrop||entry.poster):entry.poster;
    var progress=opts.progress;
    return el('button',{class:'tile'+(opts.wide?' wide':''),type:'button',title:entry.title||'',onclick:function(){
        if(opts.onclick)return opts.onclick();
        location.hash='#/title/'+entry.mediaType+'/'+entry.tmdbId;
      }},
      el('div',{class:'poster'},poster?el('img',{src:poster,alt:'',loading:'lazy'}):el('div',{class:'fallback',text:initials(entry.title)}),
        opts.badge?el('span',{class:'badge',text:opts.badge}):null,
        progress?el('div',{class:'prog'},el('i',{style:'width:'+Math.round(progress*100)+'%'})):null),
      el('div',{class:'name',text:entry.title||''}),
      el('div',{class:'sub',text:opts.sub!==undefined?opts.sub:[entry.year,entry.mediaType==='series'?'Series':'Movie',entry.voteAverage?'★ '+entry.voteAverage.toFixed(1):''].filter(Boolean).join(' · ')}));
  }
  function row(title,loader){
    var holder=el('div',{class:'row'},el('div',{class:'status',text:'Loading…'}));
    var section=el('section',null,el('h2',{class:'row-title',text:title}),holder);
    Promise.resolve().then(loader).then(function(nodes){
      if(!nodes||!nodes.length){section.remove();return}
      holder.replaceChildren.apply(holder,nodes);
    }).catch(function(e){holder.replaceChildren(el('div',{class:'status',text:e.message}))});
    return section;
  }
  function infinite(grid,status,loadPage){
    var page=0,pages=1,busy=false,done=false;
    var sentinel=el('div',{style:'height:1px'});
    async function more(){
      if(busy||done||!grid.isConnected)return;
      busy=true;status.textContent='Loading…';
      try{
        var r=await loadPage(page+1);
        if(!sentinel.isConnected)return;
        page++;pages=r.pages||page;
        r.nodes.forEach(function(n){grid.append(n)});
        done=page>=pages||!r.nodes.length;
        status.textContent=grid.children.length?'':'Nothing here yet.';
      }catch(e){if(!sentinel.isConnected)return;status.textContent=e.message;done=true}
      busy=false;
      if(!done&&sentinel.getBoundingClientRect().top<window.innerHeight+600)more();
    }
    var observer=new IntersectionObserver(function(entries){
      if(!sentinel.isConnected||done)observer.disconnect();
      else if(entries[0].isIntersecting)more();
    },{rootMargin:'600px'});
    observer.observe(sentinel);
    more();
    return sentinel;
  }

  // ------------------------------------------------------------------ pages
  function page(title){
    var p=el('div',{class:'page'});
    if(title)p.append(el('div',{class:'page-title'},el('div',{class:'eyebrow',text:'AtlasMedia'}),el('h1',{text:title})));
    return p;
  }

  async function viewHome(root){
    var p=page(null);
    p.append(el('div',{id:'pairing-banner'}));
    p.append(el('div',{class:'welcome'},
      el('div',{class:'brand-badge'},el('img',{src:BRAND_ICON,alt:'AtlasMedia'})),
      el('div',{class:'welcome-copy'},
        el('div',{class:'eyebrow',text:'AtlasMedia'}),
        el('h1',{text:state.me&&state.me.profile?'Welcome back, '+state.me.profile.name:'Welcome to AtlasMedia'}),
        el('div',{class:'meta',text:'Your library, your screens, one home cinema. Pick up where you left off or explore something new.'}),
        el('div',{class:'toolbar'},
          button('Browse library',function(){navigate('library')}),
          button('Discover',function(){navigate('discover')}),
          button('Open media',function(){playMedia(null)})))));
    p.append(row('Continue watching',async function(){
      var r=await api('/history/continue-watching?limit=16');
      var nodes=await Promise.all(r.items.map(async function(h){
        var d=await details(h.mediaType,h.tmdbId).catch(function(){return null});
        if(!d)return null;
        var label=h.season!=null?'S'+h.season+' E'+h.episode:'Movie';
        return tile(d,{wide:true,progress:h.progress,sub:label+(h.durationSeconds&&h.playheadSeconds?' · '+Math.max(1,Math.round((h.durationSeconds-h.playheadSeconds)/60))+' min left':''),
          onclick:function(){play(d,h.season,h.episode)}});
      }));
      return nodes.filter(Boolean);
    }));
    p.append(row('Recently added to your library',async function(){
      var idx=await libraryIndex();
      return idx.items.slice().sort(function(a,b){return String(b.addedAt).localeCompare(String(a.addedAt))}).slice(0,24).map(function(i){return tile(i)});
    }));
    [['Trending movies','movie','trending'],['Trending series','series','trending'],['Popular movies','movie','popular'],['Popular series','series','popular']].forEach(function(spec){
      p.append(row(spec[0],async function(){
        var r=await api('/metadata/discover?type='+spec[1]+'&catalog='+spec[2]+'&page=1');
        return r.results.map(function(e){return tile(e)});
      }));
    });
    // TMDB terms: credit with the TMDB logo wherever TMDB data is shown.
    p.append(el('footer',{class:'credit'},el('img',{src:'data:image/svg+xml,%3Csvg%20fill%3D%22%2301B4E4%22%20role%3D%22img%22%20viewBox%3D%220%200%2024%2024%22%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%3E%3Ctitle%3EThe%20Movie%20Database%3C%2Ftitle%3E%3Cpath%20d%3D%22M6.62%2012a2.291%202.291%200%200%201%202.292-2.295h-.013A2.291%202.291%200%200%201%2011.189%2012a2.291%202.291%200%200%201-2.29%202.291h.013A2.291%202.291%200%200%201%206.62%2012zm10.72-4.062h4.266a2.291%202.291%200%200%200%202.29-2.291%202.291%202.291%200%200%200-2.29-2.296H17.34a2.291%202.291%200%200%200-2.291%202.296%202.291%202.291%200%200%200%202.29%202.29zM2.688%2020.645h8.285a2.291%202.291%200%200%200%202.291-2.292%202.291%202.291%200%200%200-2.29-2.295H2.687a2.291%202.291%200%200%200-2.291%202.295%202.291%202.291%200%200%200%202.29%202.292zm10.881-6.354h.81l1.894-4.586H15.19l-1.154%203.008h-.013l-1.135-3.008h-1.154zm4.208%200h1.011V9.705h-1.011zm2.878%200h3.235v-.93h-2.223v-.933h1.99v-.934h-1.99v-.855h2.107v-.934h-3.112zM1.31%207.941h1.01V4.247h1.31v-.895H0v.895h1.31zm3.747%200h1.011V5.959h1.958v1.984h1.011v-4.59h-1.01v1.711H6.061V3.351H5.057zm5.348%200h3.242v-.933H11.41v-.934h1.99v-.933h-1.99v-.856h2.107v-.934h-3.112zM.162%2014.296h1.005v-3.52h.013l1.167%203.52h.765l1.206-3.52h.013v3.52h1.011v-4.59H3.82L2.755%2012.7h-.013L1.686%209.705H.156zm14.534%206.353h1.641a3.188%203.188%200%200%200%20.98-.149%202.531%202.531%200%200%200%20.824-.437%202.123%202.123%200%200%200%20.567-.713%202.193%202.193%200%200%200%20.223-.983%202.399%202.399%200%200%200-.218-1.07%201.958%201.958%200%200%200-.586-.716%202.405%202.405%200%200%200-.873-.392%204.349%204.349%200%200%200-1.046-.13h-1.519zm1.013-3.656h.596a2.26%202.26%200%200%201%20.606.08%201.514%201.514%200%200%201%20.503.244%201.167%201.167%200%200%201%20.34.412%201.28%201.28%200%200%201%20.13.587%201.546%201.546%200%200%201-.13.658%201.127%201.127%200%200%201-.347.433%201.41%201.41%200%200%201-.518.238%202.797%202.797%200%200%201-.649.07h-.538zm4.686%203.656h1.88a2.997%202.997%200%200%200%20.613-.064%201.735%201.735%200%200%200%20.554-.214%201.221%201.221%200%200%200%20.402-.39%201.105%201.105%200%200%200%20.155-.606%201.188%201.188%200%200%200-.071-.415%201.01%201.01%200%200%200-.204-.34%201.087%201.087%200%200%200-.317-.24%201.297%201.297%200%200%200-.413-.13v-.012a1.203%201.203%200%200%200%20.575-.366.962.962%200%200%200%20.216-.648%201.081%201.081%200%200%200-.149-.603%201.022%201.022%200%200%200-.389-.354%201.673%201.673%200%200%200-.54-.169%204.463%204.463%200%200%200-.6-.041h-1.712zm1.011-3.734h.687a1.4%201.4%200%200%201%20.24.022.748.748%200%200%201%20.22.075.432.432%200%200%201%20.16.147.418.418%200%200%201%20.061.236.47.47%200%200%201-.055.233.433.433%200%200%201-.146.156.62.62%200%200%201-.204.084%201.058%201.058%200%200%201-.23.026h-.745zm0%201.835h.765a1.96%201.96%200%200%201%20.266.02%201.015%201.015%200%200%201%20.26.07.519.519%200%200%201%20.204.152.406.406%200%200%201%20.08.26.481.481%200%200%201-.06.253.519.519%200%200%201-.16.168.62.62%200%200%201-.217.09%201.155%201.155%200%200%201-.237.027H21.4z%22%2F%3E%3C%2Fsvg%3E',alt:'TMDB',width:28,height:28}),
      el('div',null,el('div',{text:'This product uses the TMDB API but is not endorsed or certified by TMDB. Metadata and images come from The Movie Database (TMDB).'}),
        el('div',{text:'AtlasMedia Server is free software under the GNU General Public License version 3 or later, with no warranty. Source code: github.com/jfle/Nemesis-Server.'}))));
    root.replaceChildren(p);
    watchPairing();
  }

  var discoverState={type:'movie',catalog:'popular',genre:''};
  var GENRES=${JSON.stringify(genres)};
  async function viewDiscover(root){
    var p=page('Discover');
    var types=el('div',{class:'chips'}),cats=el('div',{class:'chips'});
    var genre=el('select',{'aria-label':'Genre'});
    var grid=el('div',{class:'grid'}),status=el('div',{class:'status'});
    var CATS=[['popular','Popular'],['trending','Trending'],['recent','New'],['top_rated','Top rated'],['greek','Greek']];
    function chips(host,list,key,onPick){
      host.replaceChildren.apply(host,list.map(function(c){
        return el('button',{class:'chip'+(discoverState[key]===c[0]?' on':''),type:'button',onclick:function(){discoverState[key]=c[0];onPick()}},c[1]);
      }));
    }
    function draw(){
      chips(types,[['movie','Movies'],['series','Series']],'type',function(){discoverState.genre='';draw()});
      chips(cats,CATS,'catalog',draw);
      var list=(GENRES&&GENRES[discoverState.type])||[];
      genre.replaceChildren.apply(genre,[el('option',{value:'',text:'All genres'})].concat(list.map(function(g){return el('option',{value:g[0],text:g[1]})})));
      genre.value=discoverState.genre;
      grid.replaceChildren();
      var old=p.querySelector('.sentinel');if(old)old.remove();
      var s=infinite(grid,status,async function(n){
        var q=new URLSearchParams({type:discoverState.type,catalog:discoverState.catalog,genre:discoverState.genre,page:String(n)});
        var r=await api('/metadata/discover?'+q);
        return {pages:r.pages,nodes:r.results.map(function(e){return tile(e)})};
      });
      s.className='sentinel';p.append(s);
    }
    genre.onchange=function(){discoverState.genre=genre.value;draw()};
    p.append(types,cats,el('div',{class:'toolbar'},genre),grid,status);
    root.replaceChildren(p);
    draw();
  }

  var lastQuery='';
  async function viewSearch(root){
    var p=page('Search');
    var input=el('input',{type:'search',class:'searchbox',placeholder:'Movies and series',value:lastQuery,'aria-label':'Search movies and series',autofocus:true});
    var grid=el('div',{class:'grid'}),status=el('div',{class:'status'});
    var timer,seq=0;
    async function run(){
      var q=input.value.trim();lastQuery=q;var mine=++seq;
      if(!q){grid.replaceChildren();status.textContent='Type a title, then pick a result.';return}
      status.textContent='Searching…';
      try{
        var r=await api('/metadata/search?type=multi&limit=40&query='+encodeURIComponent(q));
        if(mine!==seq)return;
        var items=(r.results||r.items||[]);
        grid.replaceChildren.apply(grid,items.map(function(e){return tile(e)}));
        status.textContent=items.length?'':'No titles match "'+q+'".';
      }catch(e){if(mine===seq)status.textContent=e.message}
    }
    input.oninput=function(){clearTimeout(timer);timer=setTimeout(run,300)};
    input.onkeydown=function(e){if(e.key==='Enter'){clearTimeout(timer);run()}};
    p.append(input,el('div',{style:'height:18px'}),grid,status);
    root.replaceChildren(p);
    input.focus();run();
  }

  var libraryState={type:'',filter:'',sort:'added'};
  async function viewLibrary(root){
    var p=page('Library');
    var types=el('div',{class:'chips'});
    var filter=el('input',{type:'search',placeholder:'Filter your library',value:libraryState.filter,'aria-label':'Filter your library'});
    var sort=el('select',{'aria-label':'Sort'},[['added','Recently added'],['watched','Recently watched'],['title','Title'],['year','Year']].map(function(o){return el('option',{value:o[0],text:o[1]})}));
    sort.value=libraryState.sort;
    var grid=el('div',{class:'grid'}),status=el('div',{class:'status',text:'Loading…'});
    p.append(types,el('div',{class:'toolbar'},filter,sort),grid,status);
    root.replaceChildren(p);
    var idx;
    state.index=null;
    try{idx=await libraryIndex()}catch(e){status.textContent=e.message;return}
    function draw(){
      types.replaceChildren.apply(types,[['','Remaining'],['movie','Movies'],['series','Series'],['progress','In progress'],['unwatched','Unwatched'],['watched','Watched']].map(function(c){
        return el('button',{class:'chip'+(libraryState.type===c[0]?' on':''),type:'button',onclick:function(){libraryState.type=c[0];draw()}},c[1]);
      }));
      var q=libraryState.filter.toLowerCase();
      var items=idx.items.filter(function(i){
        var s=i.state||{};
        if(!!s.completed !== (libraryState.type==='watched'))return false;
        if(libraryState.type==='movie'||libraryState.type==='series'){if(i.mediaType!==libraryState.type)return false}
        else if(libraryState.type==='progress'){if(!(s.progress>0||s.watched))return false}
        else if(libraryState.type==='unwatched'){if(s.watched||s.progress>0)return false}
        return !q||String(i.title).toLowerCase().indexOf(q)>=0||String(i.originalTitle||'').toLowerCase().indexOf(q)>=0;
      });
      var by=libraryState.sort;
      items.sort(function(a,b){
        if(by==='title')return String(a.title).localeCompare(String(b.title));
        if(by==='year')return (b.year||0)-(a.year||0);
        if(by==='watched')return String((b.state||{}).lastWatchedAt||'').localeCompare(String((a.state||{}).lastWatchedAt||''));
        return String(b.addedAt).localeCompare(String(a.addedAt));
      });
      grid.replaceChildren.apply(grid,items.slice(0,600).map(function(i){
        var s=i.state||{};
        return tile(i,{progress:!s.completed&&s.progress?s.progress:null,badge:s.completed?'✓':null});
      }));
      status.textContent=items.length?items.length+' titles':(idx.items.length?'No titles match.':'Your library is empty. Add titles from Discover or Search.');
    }
    var t;
    filter.oninput=function(){clearTimeout(t);t=setTimeout(function(){libraryState.filter=filter.value.trim();draw()},200)};
    sort.onchange=function(){libraryState.sort=sort.value;draw()};
    draw();
    // Refresh when another player finishes an episode or background metadata arrives.
    async function refreshLibrary(){
      if(!grid.isConnected)return;
      if(!document.hidden)try{
        state.index=null;
        var fresh=await libraryIndex();
        if(grid.isConnected && JSON.stringify(fresh.items)!==JSON.stringify(idx.items)){
          idx=fresh;
          draw();
        }
      }catch(e){ /* Keep the last usable library during an outage. */ }
      if(grid.isConnected)setTimeout(refreshLibrary,60000);
    }
    setTimeout(refreshLibrary,30000);
  }

  function play(entry,season,episode){
    var idx=state.index&&state.index.byKey[entry.mediaType+':'+entry.tmdbId];
    var item={id:idx?idx.id:'discover-'+entry.mediaType+'-'+entry.tmdbId,mediaType:entry.mediaType,tmdbId:String(entry.tmdbId),title:entry.title+(season!=null&&entry.mediaType==='series'?' · S'+season+' E'+episode:'')};
    playMedia(item,season==null?undefined:season,episode==null?undefined:episode);
    state.dirty=true;
  }

  async function viewTitle(root,type,id){
    root.replaceChildren(el('div',{class:'page'},el('div',{class:'status',text:'Loading…'})));
    var d,idx,hist;
    try{
      var r=await Promise.all([details(type,id),libraryIndex().catch(function(){return null}),api('/history/'+type+'/'+encodeURIComponent(id)).catch(function(){return null})]);
      d=r[0];idx=r[1];hist=r[2];
    }catch(e){root.replaceChildren(el('div',{class:'page'},el('div',{class:'status',text:e.message})));return}
    var inLib=idx&&idx.byKey[type+':'+id];
    var targets=(hist&&hist.targets)||[];
    function target(s,e){return targets.filter(function(t){return t.season===s&&t.episode===e})[0]}
    var series=type==='series';
    var latest=targets.slice().sort(function(a,b){return String(b.lastWatchedAt).localeCompare(String(a.lastWatchedAt))})[0];
    var resumeLabel='▶ Play';
    if(!series){var m=target(null,null);if(m&&m.inProgress&&!m.watched)resumeLabel='▶ Resume';}
    else if(latest)resumeLabel=(latest.watched?'▶ Continue':'▶ Resume')+' S'+latest.season+' E'+latest.episode;
    var playBtn=el('button',{class:'btn primary',type:'button',onclick:function(){
      if(!series)return play(d);
      if(latest&&!latest.watched)return play(d,latest.season,latest.episode);
      if(latest&&latest.watched)return play(d,latest.season,latest.episode+1);
      play(d,1,1);
    }},resumeLabel);
    var libBtn=el('button',{class:'btn',type:'button'});
    function paintLib(){libBtn.textContent=inLib?'✓ In your library':'+ Add to library'}
    libBtn.onclick=async function(){
      libBtn.disabled=true;
      try{
        if(inLib){
          await api('/library/items/'+inLib.id,{method:'DELETE'});
          delete idx.byKey[type+':'+id];idx.items=idx.items.filter(function(i){return i.id!==inLib.id});inLib=null;toast('Removed from your library');
        }else{
          await loadLibraries();
          if(!state.libraryId)throw new Error('No library on this profile.');
          var body={mediaType:type,tmdbId:String(id),title:d.title};
          ['poster','year','overview','background','originalTitle'].forEach(function(k){if(d[k]!=null)body[k]=d[k]});
          var res=await api('/libraries/'+state.libraryId+'/items',{method:'POST',body:body});
          inLib=res.item;idx.byKey[type+':'+id]=inLib;idx.items.unshift(inLib);toast('Added to your library');
        }
      }catch(e){toast(e.message,'error')}
      libBtn.disabled=false;paintLib();
    };
    paintLib();
    var facts=[d.year,series?'Series':'Movie',d.runtimeMinutes?d.runtimeMinutes+' min':'',d.voteAverage?'★ '+d.voteAverage.toFixed(1):'',(d.genres||[]).slice(0,3).join(', ')].filter(Boolean).join(' · ');
    var hero=el('div',{class:'hero'},el('div',{class:'bg',style:d.backdrop||d.background?'background-image:url("'+String(d.backdrop||d.background).replace(/"/g,'')+'")':''}),
      el('button',{class:'btn ghost small back',type:'button',onclick:function(){history.length>1?history.back():navigate('home')}},'← Back'),
      el('div',{class:'info'},el('h1',{text:d.title}),el('div',{class:'facts',text:facts}),
        d.tagline?el('div',{class:'meta',style:'font-style:italic;margin-bottom:8px',text:d.tagline}):null,
        el('p',{text:d.overview||''}),el('div',{class:'actions'},playBtn,libBtn)));
    var body=el('div',{class:'page'});
    root.replaceChildren(hero,body);
    if(series){
      var seasons=(d.seasons||[]).filter(function(s){return s.seasonNumber>0||(d.seasons||[]).length===1});
      if(seasons.length){
        var pick=el('select',{'aria-label':'Season'},seasons.map(function(s){return el('option',{value:s.seasonNumber,text:s.name||'Season '+s.seasonNumber})}));
        var list=el('div',{class:'episodes'});
        pick.value=String(latest&&latest.season!=null?latest.season:seasons[0].seasonNumber);
        if(!pick.value)pick.value=String(seasons[0].seasonNumber);
        var loadSeason=async function(){
          list.replaceChildren(el('div',{class:'status',text:'Loading episodes…'}));
          try{
            var s=(await api('/metadata/series/'+encodeURIComponent(id)+'/seasons/'+pick.value)).season;
            var today=new Date().toISOString().slice(0,10);
            list.replaceChildren.apply(list,s.episodes.map(function(e){
              var t=target(+pick.value,e.episodeNumber),aired=!e.airDate||e.airDate<=today;
              return el('button',{class:'ep',type:'button',disabled:!aired,onclick:function(){play(d,+pick.value,e.episodeNumber)}},
                el('div',{class:'still'},e.still?el('img',{src:e.still,alt:'',loading:'lazy'}):null,
                  t&&!t.watched&&t.progress?el('div',{class:'prog'},el('i',{style:'width:'+Math.round(t.progress*100)+'%'})):null),
                el('div',{style:'min-width:0'},el('div',{class:'t',text:e.episodeNumber+'. '+(e.name||'Episode '+e.episodeNumber)}),
                  el('div',{class:'meta',text:[e.airDate,e.runtimeMinutes?e.runtimeMinutes+' min':''].filter(Boolean).join(' · ')+(aired?'':' · not aired yet')}),
                  el('div',{class:'d',text:e.overview||''})),
                t&&t.watched?el('span',{class:'w',text:'✓ Watched'}):null);
            }));
          }catch(e){list.replaceChildren(el('div',{class:'status',text:e.message}))}
        };
        pick.onchange=loadSeason;
        body.append(el('div',{class:'toolbar'},el('h2',{class:'row-title',style:'margin:0 12px 0 0',text:'Episodes'}),pick),list);
        loadSeason();
      }
    }
    if(d.cast&&d.cast.length){
      body.append(el('h2',{class:'row-title',text:'Cast'}),el('div',{class:'cast'},d.cast.slice(0,16).map(function(c){
        return el('div',null,c.profile?el('img',{src:c.profile,alt:'',loading:'lazy'}):el('div',{class:'ph'}),el('div',{text:c.name}),el('div',{class:'meta',text:c.character||''}));
      })));
    }
  }

  // ------------------------------------------------------------------ pairing (TVs ask from the HA panel)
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
        return el('div',{class:'banner toolbar'},el('span',{style:'flex:1',text:label+' wants to pair. Check that it shows the code '+device.userCode+'.'}),
          el('button',{class:'btn primary small',type:'button',onclick:async function(){
            host.dataset.busy='1';
            try{await api('/auth/device/approve',{method:'POST',body:{userCode:device.userCode}});toast(label+' is paired.')}
            catch(e){toast(e.message,'error')}
            delete host.dataset.busy;tick();
          }},'Approve'));
      }));
    };
    tick();pairingTimer=setInterval(tick,5000);
  }

  // ------------------------------------------------------------------ shell
  var VIEWS={home:viewHome,discover:viewDiscover,search:viewSearch,library:viewLibrary};
  var NAV=${JSON.stringify(PLAYER_ROUTES.map((id) => [id, id[0]!.toUpperCase() + id.slice(1), ICONS[id]]))};
  function shell(){
    var rail=el('nav',{class:'rail','aria-label':'Main'},el('div',{class:'logo',html:'<img src="'+BRAND_ICON+'" alt="AtlasMedia">'}),
      NAV.map(function(n){return el('a',{href:'#/'+n[0],'data-view':n[0],html:'<svg viewBox="0 0 24 24">'+n[2]+'</svg><span>'+n[1]+'</span>'})}),
      el('div',{class:'spacer'}),
      el('a',{href:PREFIX+'/console#operations',title:'Player operations',html:'<svg viewBox="0 0 24 24"><path d="M2 12h5l3-8 4 16 3-8h5"/></svg><span>Operations</span>'}),
      el('a',{href:PREFIX+'/console',title:'Server console: profiles, history, lists, imports',html:'<svg viewBox="0 0 24 24">${ICONS.console}</svg><span>Console</span>'}));
    app.replaceChildren(rail,el('main',{id:'view'}));
  }
  function render(){
    var view=document.getElementById('view');
    if(!view)return;
    var hash=(location.hash||'').replace(/^#\/?/,'');
    var parts=hash.split('/');
    var name=parts[0]||'home';
    document.querySelectorAll('.rail a[data-view]').forEach(function(a){a.classList.toggle('active',a.dataset.view===name)});
    window.scrollTo(0,0);
    if(name==='title'&&(parts[1]==='movie'||parts[1]==='series')&&parts[2])return viewTitle(view,parts[1],decodeURIComponent(parts[2]));
    var content=el('div');
    view.replaceChildren(content);
    Promise.resolve((VIEWS[name]||viewHome)(content)).catch(function(e){
      content.replaceChildren(el('div',{class:'status',text:e.message||'Unable to load this page.'}));
    });
  }
  window.addEventListener('hashchange',function(){state.dirty=false;closeModal();render()});

  function renderLogin(){
    app.replaceChildren(el('div',{class:'login'},el('div',{class:'card'},
      el('div',{class:'brand-lockup'},
        el('div',{class:'brand-badge'},el('img',{src:BRAND_ICON,alt:'AtlasMedia'})),
        el('div',null,el('h1',{text:'AtlasMedia'}),el('p',{class:'brand-tag',text:'Your library. Your screens. One home cinema.'}))),
      el('p',{class:'meta',text:'Open this page from the AtlasMedia panel in Home Assistant to sign in automatically, or pair this browser with a code approved on a signed-in device.'}),
      pairBrowser())));
  }
  async function start(){
    state.me=await api('/auth/me');
    shell();
    if(START&&!location.hash)history.replaceState(null,'','#/'+START);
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
