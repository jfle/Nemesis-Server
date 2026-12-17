import { genres, themes } from '../metadata/catalogs.js';

export const PLAYER = String.raw`
function button(text, onclick) { return el('button',{class:'btn',type:'button',text,onclick}); }
function pairBrowser(){
  const panel=el('div',{class:'field'});
  const start=button('Pair this browser',async()=>{
    start.disabled=true;
    try {
      const p=await rawRequest('/auth/device/start',{auth:false,method:'POST',body:{deviceName:'AtlasMedia Web',platform:'web'}});
      panel.replaceChildren(el('strong',{text:p.userCode}),el('a',{href:p.verificationUriComplete,target:'_blank',rel:'noreferrer',text:'Approve on another signed-in device'}));
      while(panel.isConnected && Date.now()<Date.parse(p.expiresAt)){
        await new Promise(resolve=>setTimeout(resolve,1000*Math.max(3,p.interval)));
        if(!panel.isConnected)return;
        const t=await rawRequest('/auth/device/token',{auth:false,method:'POST',body:{deviceCode:p.deviceCode}});
        if(t.accessToken){saveTokens(t.accessToken,t.refreshToken);await afterLogin();return}
      }
      panel.textContent='Pairing expired.';
    }catch(e){panel.textContent=e.message}finally{start.disabled=false}
  });
  return el('div',{class:'field'},start,panel,button('Play a local file',()=>playMedia(null)));
}
function discoverHome(root){
  const grid=el('div',{class:'grid'});
  const notice=el('p',{class:'meta',role:'status'});
  const query=el('input',{type:'search',placeholder:'Search titles…','aria-label':'Search titles'});
  function filter(name,options){
    return el('select',{'aria-label':name},options.map(([value,text])=>el('option',{value,text})));
  }
  const type=filter('Media type',[['movie','Movies'],['series','Series']]);
  const catalog=filter('Catalog',[]), genre=filter('Genre',[]);
  const region=el('input',{value:localStorage.getItem('nemesis.region')||'GR',maxlength:2,'aria-label':'Service region',style:'width:60px;text-transform:uppercase'});
  const themes=${JSON.stringify(Object.entries(themes).map(([id,t])=>[id,t.name]))};
  const genres=${JSON.stringify(genres)};
  const years=filter('Year',[['','Any year'],...Array.from({length:5},(_,i)=>{const y=new Date().getFullYear()-i;return ['y'+y,String(y)]}),
    ...[2020,2010,2000,1990,1980].map(y=>[String(y),y+'s']),['old','Before 1980']]);
  const rating=filter('Rating',[['','Any rating'],['6','6+'],['7','7+'],['8','8+']]);
  const sort=filter('Sort',[['popular','Popular'],['rating','Highest rated'],['newest','Newest'],['oldest','Oldest']]);
  const cap=filter('Episodes',[10,6,8,12,15].map(n=>[n,'Up to '+n+' episodes']));
  const instant=el('input',{type:'checkbox',style:'width:auto'});
  const instantLabel=el('label',{class:'check'},instant,' Instant only');
  const custom=el('input',{type:'text',maxlength:60,placeholder:'Category keyword','aria-label':'Category keyword'});
  const customKey='nemesis.categories.'+(state.me?.profileId||state.libraryId||'default');
  const saved=JSON.parse(localStorage.getItem(customKey)||'[]');
  const saveCategory=button('Save category',()=>{
    const word=custom.value.trim();
    if(!word)return;
    const index=saved.indexOf(word);
    if(index<0)saved.push(word);else saved.splice(index,1);
    localStorage.setItem(customKey,JSON.stringify(saved));
    catalogs();catalog.value=index<0?'saved-'+(saved.length-1):'custom';configure();load();
  });
  const cache=new Map();
  let catalogRevision=0;
  function choices(node,options){
    const old=node.value;
    node.replaceChildren(...options.map(([value,text])=>el('option',{value,text})));
    if(options.some(([id])=>id===old))node.value=old;
  }
  function catalogs(){
    const seq=++catalogRevision;
    const series=type.value==='series';
    choices(genre,[['','All genres'],...genres[type.value]]);
    choices(catalog,[['popular','Popular'],['trending','Trending this week'],['recent',series?'New series':'New releases'],
      ['top_rated','Top rated'],['greek','Greek'],...(series?[['limited','Limited series']]:[])]);
    const group=el('optgroup',{label:'Categories'});
    choices(group,[...(series?[['documentaries','Documentaries'],...themes]:[]),['custom','Custom keyword']]);
    catalog.append(group);
    if(saved.length){
      const mine=el('optgroup',{label:'My categories'});
      choices(mine,saved.map((word,i)=>['saved-'+i,word]));
      catalog.append(mine);
    }
    api('/metadata/discover?catalog=services&type='+type.value+'&region='+encodeURIComponent(region.value)).then(data=>{
      if(seq!==catalogRevision||!data.services?.length)return;
      const services=el('optgroup',{label:'Services · '+region.value});
      choices(services,data.services.map(([id,name])=>['service-'+id,name]));
      catalog.append(services);
    }).catch(()=>{region.title='Service list unavailable. Check the region.'});
  }
  function configure(){
    const c=catalog.value;
    sort.value=c==='recent'?'newest':c==='top_rated'?'rating':'popular';
    instant.checked=['greek','documentaries'].includes(c)||themes.some(([id])=>id===c);
    if(c.startsWith('saved-'))custom.value=saved[Number(c.slice(6))];
    cap.hidden=c!=='limited';custom.hidden=c!=='custom'&&!c.startsWith('saved-');
    saveCategory.hidden=custom.hidden;
    saveCategory.textContent=saved.includes(custom.value.trim())?'Remove category':'Save category';
    years.hidden=c==='recent';
    genre.hidden=['trending','documentaries'].includes(c)||themes.some(([id])=>id===c);
    if(genre.hidden)genre.value='';
    if(years.hidden)years.value='';
  }
  const more=button('Load more',()=>load(page+1));
  let page=1, revision=0, timer;
  function show(entry){
    const play=button('▶ Play',()=>playMedia({...entry,id:'discover-'+entry.mediaType+'-'+entry.tmdbId}));
    play.classList.add('primary');
    const save=button('Add to library',async()=>{
      save.disabled=true;
      try{
        await loadLibraries();
        if(!state.libraryId)throw Error('Select a library first.');
        const {mediaType,tmdbId,title,poster,year,overview,background,originalTitle}=entry;
        const body=Object.fromEntries(Object.entries({mediaType,tmdbId,title,poster,year,overview,background,originalTitle}).filter(([,v])=>v!=null));
        const {item}=await api('/libraries/'+state.libraryId+'/items',{method:'POST',body});
        state.dirty=true;
        save.textContent='Open in library';
        save.replaceWith(button('Open in library',()=>openItem(item.id)));
      }catch(e){save.disabled=false;toast(e.message,'error')}
    });
    openModal(el('div',null,modalHeader(entry.title,[entry.year,entry.mediaType,entry.voteAverage?entry.voteAverage.toFixed(1)+' / 10':''].filter(Boolean).join(' · ')),
      entry.background?el('img',{src:entry.background,alt:'',style:'width:100%;max-height:32vh;object-fit:cover;border-radius:12px'}):null,
      el('p',{text:entry.overview||'No synopsis available.'}),el('div',{class:'toolbar'},play,save)));
  }
  let loaded=new Map();
  function draw(){
    const items=[...loaded.values()].filter(e=>!instant.checked||cache.get(e.mediaType+e.tmdbId)===true);
    if(sort.value==='rating')items.sort((a,b)=>(b.voteAverage||0)-(a.voteAverage||0));
    if(['oldest','newest'].includes(sort.value))items.sort((a,b)=>((a.year||0)-(b.year||0))*(sort.value==='oldest'?1:-1));
    grid.replaceChildren(...items.map(entry=>{
      const available=cache.get(entry.mediaType+entry.tmdbId);
      return el('button',{class:'card',type:'button',onclick:()=>show(entry)},
        el('div',{class:'poster'},entry.poster?el('img',{src:entry.poster,alt:'',loading:'lazy'}):el('div',{class:'poster-fallback',text:initials(entry.title)})),
        el('div',{class:'card-title',text:entry.title}),
        el('div',{class:'card-sub',text:[entry.year,entry.voteAverage?'★ '+entry.voteAverage.toFixed(1):'',available?'⚡ Instant':''].filter(Boolean).join(' · ')}));
    }));
    notice.textContent=items.length?'':instant.checked&&loaded.size?'No confirmed instant links. Turn off Instant only or load more.':'No titles found. Try another filter.';
  }
  async function load(next=1){
    clearTimeout(timer);
    const request=++revision, search=query.value.trim(), c=catalog.value.startsWith('saved-')?'custom':catalog.value;
    const active=()=>request===revision&&grid.isConnected;
    for(const node of [genre,catalog,years,rating,cap,custom,saveCategory])node.disabled=!!search;
    more.hidden=true;
    notice.textContent='Loading…';
    if(next===1){grid.replaceChildren();loaded.clear()}
    if(!search&&c==='custom'&&!custom.value.trim()){notice.textContent='Enter a category keyword.';return}
    const params=new URLSearchParams({type:type.value,sort:sort.value,page:next,catalog:c,cap:cap.value,
      region:region.value,years:years.value,minRating:rating.value,genre:genre.value});
    if(c==='custom')params.set('keyword',custom.value.trim());
    try{
      const data=await api(search?'/metadata/search?type='+type.value+'&query='+encodeURIComponent(search):'/metadata/discover?'+params);
      if(!active())return;
      page=next;
      data.results.forEach(entry=>loaded.set(entry.tmdbId,entry));
      draw();
      if(instant.checked){
        const todo=[...loaded.values()].filter(e=>!cache.has(e.mediaType+e.tmdbId));
        let unknown=0;
        for(let i=0;i<todo.length;i+=3){
          if(!active())return;
          notice.textContent='Checking instant links… '+i+' / '+todo.length;
          await Promise.all(todo.slice(i,i+3).map(async entry=>{
            const key=entry.mediaType+entry.tmdbId;
            try{
              const check=await api('/web/play/discover-'+entry.mediaType+'-'+entry.tmdbId+'?availability=1',
                {method:'POST',body:{season:1,episode:1}});
              if(typeof check.instant==='boolean'){cache.set(key,check.instant);return}
            }catch{}
            unknown++;
          }));
          if(!active())return;
          draw();
        }
        if(unknown)notice.textContent=unknown+' titles could not be checked. Turn off Instant only to see all titles.';
      }
      more.hidden=!!search||page>=data.pages;
    }catch(e){if(active())notice.replaceChildren(e.message+' ',button('Retry',()=>load(next)))}
  }
  for(const field of [sort,genre,years,rating,instant,cap])field.onchange=()=>load();
  type.onchange=()=>{catalogs();configure();load()};
  catalog.onchange=()=>{configure();load()};
  region.onchange=()=>{
    region.value=region.value.toUpperCase();
    if(!/^[A-Z]{2}$/.test(region.value))region.value='GR';
    localStorage.setItem('nemesis.region',region.value);catalogs();configure();load();
  };
  query.oninput=custom.oninput=()=>{saveCategory.textContent=saved.includes(custom.value.trim())?'Remove category':'Save category';clearTimeout(timer);++revision;more.hidden=true;timer=setTimeout(()=>load(),350)};
  query.onkeydown=custom.onkeydown=e=>{if(e.key==='Enter')load()};
  const clear=button('Clear filters',()=>{
    query.value=genre.value=years.value=rating.value='';cap.value='10';configure();instant.checked=false;load();
  });
  const control=(name,node)=>el('label',{class:'field'},el('span',{class:'meta',text:name}),node);
  catalogs();configure();
  root.replaceChildren(el('h1',{text:'Discover'}),
    el('div',{class:'toolbar discover-controls',style:'margin:12px 0'},control('Type',type),control('Catalog',catalog),control('Region',region),custom,saveCategory,cap,query),
    el('div',{class:'toolbar discover-controls'},genre,years,rating,sort,instantLabel,clear),notice,grid,el('div',{style:'margin:20px auto;text-align:center'},more));
  return load();
}
async function playerHome(root){
  const info=el('p',{class:'meta',style:'overflow-wrap:anywhere'});
  const list=el('div',{class:'list-items'});
  const shelf=el('div',{class:'grid',style:'margin:20px 0'});
  loadLibraries().then(async()=>{
    if(!state.libraryId)return;
    const page=await api('/libraries/'+state.libraryId+'/items?limit=12');
    for(const i of page.items)shelf.append(el('div',null,posterCard(i),button(i.state.progress&&!i.state.watched?'▶ Resume':'▶ Play',()=>playMedia(i))));
  }).catch(()=>{shelf.textContent='Library unavailable.'});
  root.replaceChildren(el('h1',{text:'Web player'}),el('p',{text:'Select a library title to play automatically or resume where you left off.'}),
    button('Discover',()=>navigate('discover')),button('Browse library',()=>navigate('library')),button('Open file or URL',()=>playMedia(null)),shelf,info,el('h2',{text:'Next 30 days'}),list);
  api('/server/remote').then(({remote:r,fingerprint})=>{info.textContent=r?r.url+' · SHA-256 '+(fingerprint||r.certSha256||'Certificate unavailable'):'Remote HTTPS is off. Home Assistant access is separate.'}).catch(()=>{});
  try{
    const {events}=await api('/calendar?days=30');
    list.textContent=events.length?'':'No upcoming episodes.';
    events.forEach(e=>list.append(el('div',{class:'list-item',text:[e.airDate||e.date,e.seriesTitle||e.title,e.episodeTitle||e.name].filter(Boolean).join(' · ')})));
  }catch(e){list.textContent=e.message}
}
function playMedia(item, selectedSeason, selectedEpisode){
  const video=el('video',{controls:true,playsinline:true,style:'width:100%;max-height:48vh;background:black;border-radius:12px'});
  const url=el('input',{type:'url',placeholder:'Media URL · HLS, DASH or direct video','aria-label':'Media URL'});
  const file=el('input',{type:'file',accept:'video/*,audio/*'});
  const subs=el('input',{type:'file',accept:'.srt,.vtt'});
  const season=el('input',{type:'number',min:0,value:1,'aria-label':'Season'});
  const episode=el('input',{type:'number',min:1,value:1,'aria-label':'Episode'});
  const mode=el('select',{'aria-label':'Intro skip'},['button','auto','off'].map(m=>el('option',{value:m,text:m})));
  mode.value=localStorage.getItem('nemesis.skip')||(item?'auto':'button');
  mode.onchange=()=>localStorage.setItem('nemesis.skip',mode.value);
  const msg=el('p',{role:'status',class:'meta'});
  const series=item?.mediaType==='series';
  let engine,objectURL,trackURL,target,undoAt=null,skipped=false,last=0,started=false,loading=false;
  let queue=[],ticket='',segments=[],retryTimer,attempt=0,position=0;
  let delay=0,autoCues=[],manual=false,adjusted=false,subTimer,subLang='';
  let castState=null,castTimer=null,castLastCues='',castNeedsReload=false,castHadPending=false;
  const subStatus=el('span',{class:'meta'});
  const next=button('Next source',()=>advance());
  const skipButton=button('Skip 90 s',()=>skip());
  const undo=button('Undo',()=>{
    if(undoAt===null)return;
    const back=undoAt;undoAt=null;msg.textContent='';undo.hidden=true;
    if(castState){api('/api/cast/seek',{method:'POST',body:{sessionId:castState.id,position:back}}).catch(e=>msg.textContent=e.message);return}
    video.currentTime=back;
  });
  undo.hidden=true;
  const played=new Set();
  function release(){
    clearTimeout(subTimer);clearTimeout(retryTimer);attempt++;
    if(ticket)api('/web/close/'+ticket,{method:'POST'}).catch(()=>{});
    ticket='';
  }
  async function autoPlay(){
    msg.textContent='Finding streams…';
    try{
      const history=await api('/history/'+item.mediaType+'/'+encodeURIComponent(item.tmdbId)).catch(()=>null);
      if(!video.isConnected)return;
      const latest=history?.targets?.[0];
      if(series){
        season.value=selectedSeason??latest?.season??1;
        episode.value=selectedEpisode??latest?.episode??1;
      }
      target={mediaType:item.mediaType,tmdbId:item.tmdbId,season:series?+season.value:null,episode:series?+episode.value:null};
      const current=history?.targets?.find(t=>t.season===target.season&&t.episode===target.episode);
      position=current&&!current.watched?current.playheadSeconds||0:0;
      const result=await api('/web/play/'+encodeURIComponent(item.id),{method:'POST',body:target});
      if(!video.isConnected)return;
      queue=result.sources;
      if(!queue.length){msg.textContent='No direct streams found for this title. Try again later.';next.hidden=true;return}
      advance();
    }catch(e){msg.textContent=e.message}
  }
  function showCues(){
    const t=video.querySelector('track');
    if(t){t.remove();if(trackURL)URL.revokeObjectURL(trackURL)}
    let track=video._autoTrack;
    if(!track)track=video._autoTrack=video.addTextTrack('subtitles','AtlasMedia');
    track.mode='showing';
    for(const cue of Array.from(track.cues||[]))track.removeCue(cue);
    for(const c of autoCues)if(c.end+delay>0)track.addCue(new VTTCue(Math.max(0,c.start+delay),c.end+delay,c.text));
    syncCastCues(false);
  }
  function activeCues(){
    const local=video.querySelector('track')?.track;
    const track=local&&local.mode==='showing'&&local.cues?.length?local
      :video._autoTrack&&video._autoTrack.mode==='showing'?video._autoTrack:null;
    if(!track||!track.cues)return [];
    return Array.from(track.cues).filter(c=>c.endTime>0&&c.text&&c.text.trim())
      .map(c=>({start:Math.max(0,c.startTime),end:c.endTime,text:c.text}));
  }
  function syncCastCues(force){
    if(!castState)return;
    const cues=activeCues();
    if(!cues.length)return;
    const data=JSON.stringify(cues);
    const reload=castNeedsReload;
    if(!force&&!reload&&data===castLastCues)return;
    castLastCues=data;castNeedsReload=false;
    api('/api/cast/subtitles',{method:'POST',body:{sessionId:castState.id,cues,lang:subLang,reload}}).catch(()=>{});
  }
  function shift(n){
    if(!autoCues.length)return;
    adjusted=true;delay=Math.round((delay+n)*10)/10;castNeedsReload=true;showCues();subStatus.textContent='Offset '+delay+' s';
  }
  const NAMES={ell:'Greek',eng:'English',deu:'German',fra:'French',spa:'Spanish',ita:'Italian'};
  const langName=(l)=>NAMES[l]||l||'Subtitles';
  let syncAsked=false;
  // 6.11.1: the server picks Greek built in, Greek made for this file, a translation of the built-in subtitles,
  // other Greek, a translation of the best online subtitle, then English. Built-in and translated subtitles
  // grow while you watch, so they are asked for again every few seconds.
  function captionsFor(id,path,query){
    clearTimeout(subTimer);
    const at=Math.floor(video.currentTime||position||0);
    api(path+'captions?at='+at+(query?'&'+query:'')).then(r=>{
      if(id!==attempt||manual)return;
      subLang=r.lang||subLang;
      let pendingFinished=false;
      if(r.pending)castHadPending=true;
      else if(castHadPending){castHadPending=false;pendingFinished=true}
      if(r.embedded||r.pending)subTimer=setTimeout(()=>captionsFor(id,path,''),4000);
      const name=langName(r.lang);
      const how=r.translated?(r.embedded?' · translated from the built-in '+langName(r.from):' · translated from '+langName(r.from)+' (OpenSubtitles)')
        :r.embedded?' · built in':r.exact?' · made for this file':r.step==='fallback'?' · no Greek found':' · OpenSubtitles';
      if(!r.cues?.length){
        subStatus.textContent=r.translated?'Translating to Greek from '+langName(r.from)+'…':r.embedded?name+how+' · waiting for dialogue':'No matching subtitles';
        return;
      }
      if(pendingFinished)castNeedsReload=true;
      autoCues=r.cues;if(!adjusted&&!syncAsked)delay=r.shift||0;showCues();
      subStatus.textContent=name+how+(r.pending?' · translating…':'')+(r.note?' · '+r.note:'');
      if(!r.exact&&!syncAsked){
        syncAsked=true;
        subStatus.textContent+=' · checking sync…';
        api(path+'sync').then(result=>{
          if(id!==attempt||manual||adjusted)return;
          const previous=delay;delay=result.shift||0;
          if(delay!==previous)castNeedsReload=true;
          if(delay||delay!==previous)showCues();
          subStatus.textContent=subStatus.textContent.replace(' · checking sync…','')+(delay?' · synced '+delay+' s':' · original timing');
        }).catch(()=>{});
      }
    }).catch(()=>{if(id===attempt)subStatus.textContent='No subtitles available'});
  }
  /** Lists the video's own subtitles and the OpenSubtitles results, to use or translate into Greek by hand. */
  const choices=el('div',{class:'field'});
  async function loadChoices(){
    if(!ticket){choices.textContent='Start playback first.';return}
    const id=attempt,path='/web/media/'+ticket+'/';
    choices.textContent='Loading…';
    try{
      const o=await api(path+'subtitles');
      if(id!==attempt)return;
      const pick=(choice,translate,label)=>{
        manual=false;adjusted=false;syncAsked=false;delay=0;autoCues=[];subLang='';castNeedsReload=true;
        if(video._autoTrack)for(const cue of Array.from(video._autoTrack.cues||[]))video._autoTrack.removeCue(cue);
        video.querySelector('track')?.remove();
        subStatus.textContent=label+'…';
        captionsFor(id,path,'choice='+encodeURIComponent(choice)+(translate?'&translate=1':''));
      };
      const row=(text,choice,lang,detail)=>el('div',{class:'toolbar'},
        el('span',{class:'meta',text:text+(detail?' · '+detail:'')}),
        button('Use',()=>pick(choice,false,text)),
        o.translate&&lang!=='ell'&&lang!=='gre'?button('Translate to Greek',()=>pick(choice,true,'Translating '+text)):null);
      const rows=[
        ...o.embedded.map(t=>row('Built in · '+langName(t.lang==='gre'?'ell':t.lang==='en'?'eng':t.lang)+(t.label?' · '+t.label:''),'embedded:'+t.index,t.lang,t.active?'in use':'')),
        ...o.online.map(s=>row('OpenSubtitles · '+s.name,'online:'+s.i,s.lang,(s.exact?'made for this file · ':'')+s.label)),
      ];
      choices.replaceChildren(...(rows.length?rows:[el('span',{class:'meta',text:'No other subtitles found for this stream.'})]),
        o.translate?el('span',{class:'meta',text:''}):el('span',{class:'meta',text:'Translation needs a provider on the server.'}));
    }catch(e){choices.textContent='Could not list subtitles. '+e.message}
  }
  async function advance(){
    if(!video.isConnected)return;
    stopCasting(true);
    if(started)position=video.currentTime;
    release();const id=attempt;video.onerror=null;video.onloadedmetadata=null;
    engine?.destroy();engine=null;video.pause();video.removeAttribute('src');video.load();
    if(video._autoTrack)video._autoTrack.mode='disabled';
    segments=[];autoCues=[];started=false;delay=0;adjusted=false;syncAsked=false;subLang='';castHadPending=false;choices.replaceChildren();
    ticket=queue.shift();next.hidden=!queue.length;
    if(!ticket){msg.textContent='No playable stream responded. Close and retry.';return}
    const path='/web/media/'+ticket+'/';
    msg.textContent='Preparing '+(series?'S'+season.value+' E'+episode.value:'movie')+'…';
    const failed=()=>{if(id===attempt&&video.isConnected)advance()};
    retryTimer=setTimeout(failed,52000);
    try{
      const src=apiUrl(path+'index.m3u8');
      if(window.Hls?.isSupported()){
        engine=new Hls({startPosition:position||0,maxBufferLength:18,maxMaxBufferLength:30,manifestLoadPolicy:{default:{maxTimeToFirstByteMs:33000,maxLoadTimeMs:35000,timeoutRetry:null,errorRetry:null}},fragLoadPolicy:{default:{maxTimeToFirstByteMs:36000,maxLoadTimeMs:50000,timeoutRetry:null,errorRetry:null}}});
        engine.on(Hls.Events.ERROR,(_,d)=>{if(d.fatal)failed()});
        engine.loadSource(src);engine.attachMedia(video);
      }else{
        video.onloadedmetadata=()=>{if(position)video.currentTime=position};
        video.src=src;
      }
      video.onerror=failed;
      if(series)api(path+'markers').then(m=>{if(id===attempt)segments=m}).catch(()=>{});
      subStatus.textContent='Finding subtitles…';
      captionsFor(id,path,'');
      await video.play();
    }catch(e){
      if(id!==attempt)return;
      if(e.name==='NotAllowedError'){clearTimeout(retryTimer);msg.textContent='Press ▶ to start playback.'}
      else failed();
    }
  }
  function report(eventType){
    if(!target||!started)return;
    const body={...target,eventType,positionSeconds:video.currentTime,deviceId:'nemesis-web'};
    if(Number.isFinite(video.duration))body.durationSeconds=video.duration;
    api('/viewing/events',{method:'POST',body}).catch(e=>msg.textContent='Progress could not sync. '+e.message);
  }
  function stop(){
    stopCasting(true);
    if(!video.ended)report('stop');
    started=false;target=null;video.pause();engine?.destroy();engine=null;
    video.removeAttribute('src');video.load();
    if(objectURL)URL.revokeObjectURL(objectURL);
    objectURL=null;
  }
  async function load(local){
    if(loading)return;
    if(!local&&!/^https?:\/\//i.test(url.value.trim())){msg.textContent='Enter an HTTP or HTTPS address.';return}
    if(series&&(!season.value||!episode.value||!episode.checkValidity()||!season.checkValidity())){msg.textContent='Choose a season and episode.';return}
    loading=true;stop();skipped=false;undoAt=null;last=0;msg.textContent='';
    try{
      let resume=0;
      if(item){
        target={mediaType:item.mediaType,tmdbId:item.tmdbId,season:series?+season.value:null,episode:series?+episode.value:null};
        const h=await api('/history/'+item.mediaType+'/'+encodeURIComponent(item.tmdbId)).catch(()=>null);
        if(!video.isConnected)return;
        const row=h?.targets.find(t=>t.season===target.season&&t.episode===target.episode);
        if(row&&!row.watched)resume=row.playheadSeconds||0;
      }
      const src=local?(objectURL=URL.createObjectURL(local)):url.value.trim();
      video.onloadedmetadata=()=>{if(resume>0&&resume<video.duration-3){video.currentTime=resume;skipped=true}};
      if(/\.m3u8([?#]|$)/i.test(src)&&!video.canPlayType('application/vnd.apple.mpegurl')){
        if(!window.Hls?.isSupported())throw Error('HLS is unavailable in this browser.');
        engine=new Hls();
        engine.on(Hls.Events.ERROR,(_,d)=>{if(d.fatal)msg.textContent='HLS failed. Check stream access and CORS.'});
        engine.loadSource(src);engine.attachMedia(video);
      }else if(/\.mpd([?#]|$)/i.test(src)){
        engine=dashjs.MediaPlayer().create();engine.initialize(video,src,false);
      }else video.src=src;
      await video.play();
    }catch(e){msg.textContent=e.message}finally{loading=false}
  }
  video.onplaying=()=>{clearTimeout(retryTimer);msg.textContent='';if(!started){started=true;report('start')}};
  video.onpause=()=>{if(!video.ended)report('pause')};
  video.onended=()=>report('finish');
  async function skip(){
    if(mode.value==='off'||!Number.isFinite(video.duration))return;
    if(castState){
      const current=castState;
      try{
        const r=await api('/api/cast/skip',{method:'POST',body:{sessionId:current.id}});
        if(castState!==current)return;
        undoAt=r.from;undo.hidden=false;skipped=true;
        msg.textContent=r.kind?'Skipped '+r.kind:'Skipped 90 seconds';
      }catch(e){msg.textContent=e.message}
      return;
    }
    const part=segments.find(t=>video.currentTime>=t.start&&video.currentTime<t.end);
    undoAt=video.currentTime;undo.hidden=false;skipped=true;
    if(part)played.add(part.kind);
    video.currentTime=Math.min(video.duration-0.5,part?part.end:undoAt+90);
    msg.textContent=part?'Skipped '+part.kind:'Skipped 90 seconds';
  }
  video.ontimeupdate=()=>{
    const part=segments.find(t=>video.currentTime>=t.start&&video.currentTime<t.end-0.3);
    skipButton.textContent=part?'Skip '+part.kind:'Skip 90 s';
    if(part&&mode.value==='auto'&&!played.has(part.kind)&&!video.seeking&&!video.paused)skip();
    if(!video.paused&&Date.now()-last>15000&&started){last=Date.now();report('progress')}
  };
  function keys(e){
    if(e.defaultPrevented||/INPUT|SELECT|BUTTON|TEXTAREA/.test(e.target.tagName)||e.ctrlKey||e.altKey||e.metaKey)return;
    if(e.key.toLowerCase()==='s')skip();
    else if(e.key===' ')video.paused?video.play():video.pause();
    else if(e.key==='ArrowRight'||e.key==='ArrowLeft')video.currentTime+=e.key==='ArrowRight'?10:-10;
    else if(e.key==='ArrowUp'||e.key==='ArrowDown')video.volume=Math.max(0,Math.min(1,video.volume+(e.key==='ArrowUp'?.05:-.05)));
    else return;
    e.preventDefault();
  }
  file.onchange=()=>{if(file.files[0])load(file.files[0])};
  function caption(data){
    video.querySelector('track')?.remove();
    if(trackURL)URL.revokeObjectURL(trackURL);
    trackURL=URL.createObjectURL(new Blob([data],{type:'text/vtt'}));
    const track=el('track',{kind:'subtitles',label:'Subtitles',src:trackURL,default:true});
    video.append(track);track.track.mode='showing';
    track.addEventListener('load',()=>syncCastCues(false));
    syncCastCues(false);
  }
  subs.onchange=async()=>{
    if(!subs.files[0])return;
    manual=true;if(video._autoTrack)video._autoTrack.mode='disabled';subLang='';castNeedsReload=true;subStatus.textContent='Local subtitles';
    let data=(await subs.files[0].text()).trim();
    if(!data.startsWith('WEBVTT'))data='WEBVTT\n\n'+data.replace(/(\d\d:\d\d:\d\d),(\d{3})/g,'$1.$2');
    caption(data);
  };
  // Providers are set on the server (add-on options or the console), never in the player.
  const language=el('input',{value:localStorage.getItem('nemesis.translate.lang')||'Greek','aria-label':'Translate to'});
  const aiStatus=el('span',{class:'meta'});
  const describe=(p)=>[p.label||p.id,p.model].filter(Boolean).join(' \u00b7 ');
  function loadAi(){
    return api('/ai').then(s=>{
      const active=(s.providers||[]).filter(p=>p.enabled&&p.hasKey);
      aiStatus.textContent=s.configured&&active.length
        ? 'Translated on the server with '+describe(active[0])+'.'
        : 'No translation provider is set up on the server.';
    }).catch(()=>{aiStatus.textContent='Server translation is unavailable.'});
  }
  loadAi();
  const translate=button('Translate subtitles',async()=>{
    const cues=Array.from(video.querySelector('track')?.track.cues||video._autoTrack?.cues||[]);
    if(!cues.length||!language.value.trim()){msg.textContent='Load a subtitle and choose a language.';return}
    localStorage.setItem('nemesis.translate.lang',language.value.trim());translate.disabled=true;
    try{
      msg.textContent='Translating '+cues.length+' lines on the server...';
      const result=await api('/ai/translate',{method:'POST',body:{lines:cues.map(c=>c.text),language:language.value.trim()}});
      if(!Array.isArray(result.lines)||result.lines.length!==cues.length)throw Error('Incomplete translation.');
      cues.forEach((cue,i)=>cue.text=result.lines[i]);msg.textContent='Translation ready.';castNeedsReload=true;syncCastCues(true);
    }catch(e){msg.textContent='Could not translate. Original subtitles retained. '+e.message}
    finally{translate.disabled=false}
  });
  const castStatus=el('span',{class:'meta'});
  const castPanel=el('div',{class:'toolbar',style:'display:none'});
  const castButton=button('Cast',()=>toggleCast());
  function stopCasting(notifyServer){
    clearInterval(castTimer);castTimer=null;
    const current=castState;castState=null;castLastCues='';castNeedsReload=false;
    castButton.textContent='Cast';castStatus.textContent='';castPanel.style.display='none';castButton.disabled=false;
    if(current&&notifyServer!==false)return api('/api/cast/stop',{method:'POST',body:{sessionId:current.id}}).catch(()=>{});
  }
  async function loadCastDevices(refresh){
    castPanel.replaceChildren(el('span',{class:'meta',text:'Finding Google Cast devices…'}));
    try{
      const data=await api('/api/cast/devices'+(refresh?'?refresh=1':''));
      if(!castPanel.isConnected)return;
      const devices=data.devices||[];
      castPanel.replaceChildren(...(devices.length
        ?devices.map(d=>button(d.name+(d.model&&d.model!=='Google Cast'?' · '+d.model:''),()=>startCast(d)))
        :[el('span',{class:'meta',text:'No Google Cast devices found on this network.'})]),
        button('Refresh',()=>loadCastDevices(true)));
    }catch(e){
      castPanel.replaceChildren(el('span',{class:'meta',text:e.message}),button('Retry',()=>loadCastDevices(true)));
    }
  }
  function toggleCast(){
    if(castState){stopCasting(true);return}
    if(castPanel.style.display==='none'){castPanel.style.display='';loadCastDevices(false)}
    else castPanel.style.display='none';
  }
  async function startCast(device){
    const direct=url.value.trim();
    if(!ticket&&!(/^https:\/\//i.test(direct))){msg.textContent='Play an AtlasMedia stream or enter an HTTPS video URL before casting.';castPanel.style.display='none';return}
    const body={device:device.id,title:item?.title||'AtlasMedia',position:Number.isFinite(video.currentTime)?video.currentTime:0,lang:subLang,cues:activeCues(),markers:segments,mode:mode.value};
    if(ticket)body.ticket=ticket;else body.url=direct;
    castPanel.style.display='none';castButton.disabled=true;castStatus.textContent='Starting cast on '+device.name+'…';
    try{
      const result=await api('/api/cast/start',{method:'POST',body});
      if(!video.isConnected){api('/api/cast/stop',{method:'POST',body:{sessionId:result.session.id}}).catch(()=>{});return}
      castState=result.session;
      castLastCues=JSON.stringify(body.cues);castNeedsReload=false;castHadPending=false;undoAt=null;undo.hidden=true;
      castButton.textContent='Stop casting';
      castStatus.textContent='Casting to '+result.session.device.name+(result.session.subtitle?' · with subtitles':' · no subtitles');
      video.pause();
      clearInterval(castTimer);
      castTimer=setInterval(()=>syncCastCues(false),4000);
    }catch(e){castStatus.textContent='';msg.textContent=e.message;castPanel.style.display=''}
    finally{castButton.disabled=false}
  }
  const card=openModal(el('div',null,modalHeader(item?.title||'Open media','Space · Play / pause     S · Skip 90 seconds'),
    el('div',{class:'modal-body'},video,msg,
    el('div',{class:'toolbar'},castButton,castStatus),castPanel,
    item?el('div',{class:'toolbar'},next,subStatus,button('−0.5 s',()=>shift(-0.5)),button('+0.5 s',()=>shift(0.5))):null,
    item?null:el('div',{class:'toolbar'},url,button('Play URL',()=>load(null))),
    item?null:el('label',{class:'field'},'Local file',file),el('details',null,el('summary',{text:'Load other subtitles'}),subs),
    item?el('details',{ontoggle:(ev)=>{if(ev.target.open)loadChoices()}},el('summary',{text:'Choose subtitles'}),choices):null,
    el('details',null,el('summary',{text:'Translate current subtitles'}),el('div',{class:'field'},aiStatus,el('label',{class:'field'},'Translate to',language),translate)),
    el('div',{class:'toolbar'},'Intro skip',mode,skipButton,undo)
    )),{dismissible:false});
  const closeStream=()=>{
    if(castState)fetch(apiUrl('/api/cast/stop'),{method:'POST',keepalive:true,headers:{'Content-Type':'application/json',Authorization:'Bearer '+state.token},body:JSON.stringify({sessionId:castState.id})}).catch(()=>{});
    if(ticket)fetch(apiUrl('/web/close/'+ticket),{method:'POST',keepalive:true,headers:{Authorization:'Bearer '+state.token}}).catch(()=>{});
  };
  window.addEventListener('pagehide',closeStream);
  document.addEventListener('keydown',keys);
  video.tabIndex=0;
  video.focus({preventScroll:true});
  const observer=new MutationObserver(()=>{
    if(card.isConnected)return;
    observer.disconnect();window.removeEventListener('pagehide',closeStream);document.removeEventListener('keydown',keys);release();stop();if(trackURL)URL.revokeObjectURL(trackURL);
  });
  observer.observe(modalRoot,{childList:true});
  if(item)autoPlay();
}
`;
