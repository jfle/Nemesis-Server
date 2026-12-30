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
/** onClose runs when the player closes and its page is still open. It receives a promise that settles once progress is saved. */
function playMedia(item, selectedSeason, selectedEpisode, onClose){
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
    if(castState){api('/cast/seek',{method:'POST',body:{sessionId:castState.id,position:back}}).catch(e=>msg.textContent=e.message);return}
    video.currentTime=back;
  });
  undo.hidden=true;
  let saved=Promise.resolve();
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
    api('/cast/subtitles',{method:'POST',body:{sessionId:castState.id,cues,lang:subLang,reload}}).catch(()=>{});
  }
  function shift(n){
    if(!autoCues.length)return;
    adjusted=true;delay=Math.round((delay+n)*10)/10;castNeedsReload=true;showCues();subStatus.textContent='Offset '+delay+' s';
  }
  const NAMES={ell:'Greek',eng:'English',deu:'German',fra:'French',spa:'Spanish',ita:'Italian'};
  const langName=(l)=>NAMES[l]||l||'Subtitles';
  let syncAsked=false;
  // Use embedded Greek, then online Greek, then translate online subtitles, then translate
  // built-in subtitles, with English as the fallback. Built-in and translated subtitles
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
        subStatus.textContent=r.translated?'Translating to Greek from '+langName(r.from)+'…':r.embedded?name+how+' · waiting for dialogue':'No subtitles found. Open Choose subtitles below to pick or translate subtitles.';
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
      // Say plainly when nothing came from OpenSubtitles, and point at the video's own subtitles to translate.
      const notice=o.online.length?null:el('span',{class:'meta',text:o.onlineFailed
        ?'The online subtitle search failed.'+(o.embedded.length?' You can translate the subtitles built into the video below.':'')
        :o.embedded.length?'No online subtitles were found for this title. You can translate the subtitles built into the video below.'
        :'No online or built-in text subtitles were found for this title.'});
      choices.replaceChildren(
        ...(notice?[el('div',{class:'toolbar'},notice,o.onlineFailed?button('Retry',()=>loadChoices()):null)]:[]),
        ...(rows.length?rows:o.online.length?[el('span',{class:'meta',text:'No other subtitles found for this stream.'})]:[]),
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
        engine=new Hls({startPosition:position||0,maxBufferLength:60,maxMaxBufferLength:90,backBufferLength:60,manifestLoadPolicy:{default:{maxTimeToFirstByteMs:33000,maxLoadTimeMs:35000,timeoutRetry:null,errorRetry:null}},fragLoadPolicy:{default:{maxTimeToFirstByteMs:36000,maxLoadTimeMs:50000,timeoutRetry:null,errorRetry:{maxNumRetry:2,retryDelayMs:1000,maxRetryDelayMs:4000}}}});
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
    saved=api('/viewing/events',{method:'POST',body}).catch(e=>{msg.textContent='Progress could not sync. '+e.message});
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
        const r=await api('/cast/skip',{method:'POST',body:{sessionId:current.id}});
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
  const castRemoteBtn=button('Remote',()=>openCastRemote());
  castRemoteBtn.hidden=true;
  const CAST_ICON_PLAY='<svg viewBox="0 0 24 24"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg>';
  const CAST_ICON_PAUSE='<svg viewBox="0 0 24 24"><rect x="6.5" y="5" width="4" height="14" rx="1.2" fill="currentColor"/><rect x="13.5" y="5" width="4" height="14" rx="1.2" fill="currentColor"/></svg>';
  const CAST_ICON_BACK='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12a7.5 7.5 0 1 0 2.2-5.3"/><path d="M5 4.5v4h4"/><text x="12" y="15" text-anchor="middle" font-size="7" font-weight="700" fill="currentColor" stroke="none">10</text></svg>';
  const CAST_ICON_FWD='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19 4.5v4h-4"/><text x="12" y="15" text-anchor="middle" font-size="7" font-weight="700" fill="currentColor" stroke="none">10</text></svg>';
  const CAST_ICON_CAST='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-6"/><path d="M3 16a5 5 0 0 1 5 5"/><path d="M3 12a9 9 0 0 1 9 9"/><circle cx="3.6" cy="20.4" r="1" fill="currentColor" stroke="none"/></svg>';
  const CAST_ICON_MIN='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';
  let castRemoteTimer=null,castRemoteInfo=null,castRemotePolling=false,castDragging=false;
  function fmtCastTime(value){
    var v=Math.max(0,Math.floor(Number(value)||0));
    var h=Math.floor(v/3600),m=Math.floor((v%3600)/60),sec=v%60;
    return (h?h+':'+String(m).padStart(2,'0'):String(m))+':'+String(sec).padStart(2,'0');
  }
  const remoteDeviceName=el('span',{class:'cast-remote-device-name',text:'Google Cast'});
  const remoteTitle=el('div',{class:'cast-remote-title',text:'AtlasMedia'});
  const remoteSub=el('div',{class:'cast-remote-sub',text:''});
  const remoteSlider=el('input',{type:'range',min:0,max:1000,step:1,value:0,class:'cast-remote-slider','aria-label':'Seek position'});
  const remoteCurrent=el('span',{class:'cast-remote-current',text:'0:00'});
  const remoteDuration=el('span',{class:'cast-remote-duration',text:'0:00'});
  const remotePlayBtn=el('button',{type:'button',class:'cast-remote-play','aria-label':'Play',html:CAST_ICON_PLAY});
  const remoteBack=el('button',{type:'button',class:'cast-remote-side','aria-label':'Back 10 seconds',html:CAST_ICON_BACK});
  const remoteForward=el('button',{type:'button',class:'cast-remote-side','aria-label':'Forward 10 seconds',html:CAST_ICON_FWD});
  const remoteSkipBtn=el('button',{type:'button',class:'cast-remote-pill',text:'Skip intro',hidden:true});
  const remoteUndoBtn=el('button',{type:'button',class:'cast-remote-pill',text:'Undo',hidden:true});
  const remoteStatus=el('div',{class:'cast-remote-state',text:''});
  const remoteStopBtn=el('button',{type:'button',class:'cast-remote-stop',text:'Stop casting'});
  const remoteMinBtn=el('button',{type:'button',class:'cast-remote-icon','aria-label':'Minimize remote',html:CAST_ICON_MIN});
  const castRemote=el('div',{class:'cast-remote',role:'dialog','aria-label':'Cast remote',hidden:true},
    el('div',{class:'cast-remote-shell'},
      el('div',{class:'cast-remote-top'},
        el('div',{class:'cast-remote-device'},el('span',{class:'cast-remote-dot'}),remoteDeviceName),
        remoteMinBtn),
      el('div',{class:'cast-remote-hero'},
        el('div',{class:'cast-remote-orb',html:CAST_ICON_CAST}),
        remoteTitle,remoteSub),
      el('div',{class:'cast-remote-progress'},
        remoteSlider,
        el('div',{class:'cast-remote-times'},remoteCurrent,remoteDuration)),
      el('div',{class:'cast-remote-controls'},remoteBack,remotePlayBtn,remoteForward),
      el('div',{class:'cast-remote-actions'},remoteSkipBtn,remoteUndoBtn),
      el('div',{class:'cast-remote-bottom'},remoteStatus,remoteStopBtn)));
  document.body.append(castRemote);
  function setSliderFill(){
    var max=Number(remoteSlider.max)||1;
    var p=Math.max(0,Math.min(100,(Number(remoteSlider.value)||0)/max*100));
    remoteSlider.style.setProperty('--p',p+'%');
  }
  function renderCastRemote(info){
    if(!info)return;
    castRemoteInfo=info;
    if(info.device&&info.device.name)remoteDeviceName.textContent=info.device.name;
    if(info.title)remoteTitle.textContent=info.title;
    var playing=info.playerState==='PLAYING'||info.playerState==='BUFFERING';
    remotePlayBtn.innerHTML=playing?CAST_ICON_PAUSE:CAST_ICON_PLAY;
    remotePlayBtn.setAttribute('aria-label',playing?'Pause':'Play');
    var duration=Number(info.duration)||0;
    var current=Math.max(0,Number(info.currentTime)||0);
    if(!castDragging){
      var max=duration>0?Math.round(duration*10):1000;
      remoteSlider.max=String(max);
      remoteSlider.value=String(Math.max(0,Math.min(max,duration>0?Math.round(Math.min(duration,current)*10):0)));
      remoteCurrent.textContent=fmtCastTime(current);
      setSliderFill();
    }
    remoteDuration.textContent=duration>0?fmtCastTime(duration):'--:--';
    remoteStatus.textContent=(info.playerState==='PAUSED'?'Paused':info.playerState==='BUFFERING'?'Buffering…':info.playerState==='IDLE'?'Stopped':'Playing')+' · '+((info.device&&info.device.name)||'Google Cast');
    remoteSub.textContent=info.subtitle?'Subtitles on':'Subtitles off';
    var markers=Array.isArray(info.markers)?info.markers:[];
    var marker=markers.find(m=>current>=m.start&&current<m.end-0.3);
    if(marker){remoteSkipBtn.hidden=false;remoteSkipBtn.textContent='Skip '+(marker.kind||'intro')}
    else remoteSkipBtn.hidden=true;
    remoteUndoBtn.hidden=!info.lastSkip;
  }
  async function refreshCastRemote(){
    if(!castState||castRemote.hidden||castRemotePolling)return;
    var id=castState.id;castRemotePolling=true;
    try{
      var data=await api('/cast/status?sessionId='+encodeURIComponent(id));
      if(!castState||castState.id!==id||castRemote.hidden)return;
      if(data.session){
        castState.lastSkip=data.session.lastSkip;
        castState.subtitle=data.session.subtitle;
        if(Array.isArray(data.session.markers))castState.markers=data.session.markers;
        renderCastRemote(data.session);
      }
    }catch(e){
      if(castState&&castState.id===id)remoteStatus.textContent=e.message||'Cast connection lost';
    }finally{castRemotePolling=false}
  }
  function openCastRemote(){
    if(!castState)return;
    castRemote.hidden=false;
    renderCastRemote({
      device:castState.device,
      title:item?.title||'AtlasMedia',
      subtitle:castState.subtitle,
      currentTime:castState.position||0,
      duration:castRemoteInfo?.duration||null,
      playerState:castRemoteInfo?.playerState||'PLAYING',
      markers:castState.markers||[],
      lastSkip:castState.lastSkip
    });
    remoteStatus.textContent='Connecting to '+((castState.device&&castState.device.name)||'Google Cast')+'…';
    refreshCastRemote();
    clearInterval(castRemoteTimer);
    castRemoteTimer=setInterval(()=>{if(!castRemote.hidden)refreshCastRemote()},1000);
  }
  function closeCastRemote(){
    castRemote.hidden=true;
    clearInterval(castRemoteTimer);castRemoteTimer=null;castDragging=false;
    castRemoteBtn.hidden=!castState;
  }
  function castActionError(e){
    var text=e&&e.message?e.message:'Cast command failed';
    remoteStatus.textContent=text;castStatus.textContent=text;
  }
  async function toggleCastPlayback(){
    var current=castState;if(!current)return;
    var playing=castRemoteInfo&&castRemoteInfo.playerState==='PLAYING';
    try{
      var result=await api('/cast/'+(playing?'pause':'play'),{method:'POST',body:{sessionId:current.id}});
      if(castRemoteInfo&&castState===current){
        castRemoteInfo.playerState=result.playerState||(playing?'PAUSED':'PLAYING');
        if(typeof result.currentTime==='number')castRemoteInfo.currentTime=result.currentTime;
        renderCastRemote(castRemoteInfo);
      }
    }catch(e){castActionError(e)}
  }
  async function seekCastTo(position){
    var current=castState;if(!current)return;
    var duration=Number(castRemoteInfo&&castRemoteInfo.duration)||0;
    var target=Math.max(0,duration>0?Math.min(duration,Number(position)||0):Number(position)||0);
    if(castRemoteInfo){castRemoteInfo.currentTime=target;renderCastRemote(castRemoteInfo)}
    try{
      await api('/cast/seek',{method:'POST',body:{sessionId:current.id,position:target}});
      await refreshCastRemote();
    }catch(e){castActionError(e)}
  }
  remotePlayBtn.onclick=()=>toggleCastPlayback();
  remoteBack.onclick=()=>seekCastTo((Number(castRemoteInfo&&castRemoteInfo.currentTime)||0)-10);
  remoteForward.onclick=()=>seekCastTo((Number(castRemoteInfo&&castRemoteInfo.currentTime)||0)+10);
  remoteSlider.oninput=()=>{
    castDragging=true;
    var duration=Number(castRemoteInfo&&castRemoteInfo.duration)||0;
    var cur=duration>0?Number(remoteSlider.value)/10:0;
    remoteCurrent.textContent=fmtCastTime(cur);setSliderFill();
  };
  remoteSlider.onchange=()=>{
    castDragging=false;
    var duration=Number(castRemoteInfo&&castRemoteInfo.duration)||0;
    if(duration>0)seekCastTo(Number(remoteSlider.value)/10);
  };
  remoteSkipBtn.onclick=async()=>{
    var current=castState;if(!current)return;
    try{
      await api('/cast/skip',{method:'POST',body:{sessionId:current.id}});
      await refreshCastRemote();
    }catch(e){castActionError(e)}
  };
  remoteUndoBtn.onclick=()=>{
    var from=castRemoteInfo&&castRemoteInfo.lastSkip&&castRemoteInfo.lastSkip.from;
    if(from!=null)seekCastTo(from);
  };
  remoteStopBtn.onclick=()=>stopCasting(true);
  remoteMinBtn.onclick=()=>closeCastRemote();
  function stopCasting(notifyServer){
    clearInterval(castTimer);castTimer=null;
    clearInterval(castRemoteTimer);castRemoteTimer=null;
    const current=castState;castState=null;castLastCues='';castNeedsReload=false;
    castRemote.hidden=true;castRemoteBtn.hidden=true;castRemoteInfo=null;castDragging=false;
    castButton.textContent='Cast';castStatus.textContent='';castPanel.style.display='none';castButton.disabled=false;
    if(current)engine?.startLoad?.();
    if(current&&notifyServer!==false)return api('/cast/stop',{method:'POST',body:{sessionId:current.id}}).catch(()=>{});
  }
  async function loadCastDevices(refresh){
    castPanel.replaceChildren(el('span',{class:'meta',text:'Finding Google Cast devices…'}));
    try{
      const data=await api('/cast/devices'+(refresh?'?refresh=1':''));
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
    if(ticket){
      const open=ticket;
      castPanel.style.display='none';castButton.disabled=true;castStatus.textContent='Checking the stream…';
      try{
        const source=(await api('/web/cast-source/'+open,{method:'POST'})).ticket;
        if(source!==open){
          // Casting is limited to 1080p. Play that stream here first, so subtitles and markers match what the TV gets.
          if(!video.isConnected||ticket!==open){api('/web/close/'+source,{method:'POST'}).catch(()=>{});castStatus.textContent='';castButton.disabled=false;return}
          queue.unshift(source);await advance();
          if(ticket===source&&series)segments=await api('/web/media/'+source+'/markers').catch(()=>segments);
        }
        if(!video.isConnected||ticket!==source){castStatus.textContent='';castButton.disabled=false;return}
      }catch(e){castStatus.textContent='';castButton.disabled=false;msg.textContent=e.message;return}
    }
    const body={device:device.id,title:item?.title||'AtlasMedia',position:video.currentTime||(ticket&&!started?position:0)||0,lang:subLang,cues:activeCues(),markers:segments,mode:mode.value};
    if(ticket)body.ticket=ticket;else body.url=direct;
    castPanel.style.display='none';castButton.disabled=true;castStatus.textContent='Starting cast on '+device.name+'…';
    // The TV and this page share one transcoder. Stop buffering here so they do not pull it to different positions.
    engine?.stopLoad?.();
    try{
      const result=await api('/cast/start',{method:'POST',body});
      if(!video.isConnected){api('/cast/stop',{method:'POST',body:{sessionId:result.session.id}}).catch(()=>{});return}
      castState=result.session;
      castLastCues=JSON.stringify(body.cues);castNeedsReload=false;castHadPending=false;undoAt=null;undo.hidden=true;
      castButton.textContent='Stop casting';castRemoteBtn.hidden=false;
      castStatus.textContent='Casting to '+result.session.device.name+(result.session.subtitle?' · with subtitles':' · no subtitles');
      video.pause();
      clearInterval(castTimer);
      castTimer=setInterval(()=>syncCastCues(false),4000);
      openCastRemote();
    }catch(e){engine?.startLoad?.();castStatus.textContent='';msg.textContent=e.message;castPanel.style.display=''}
    finally{castButton.disabled=false}
  }
  const card=openModal(el('div',null,modalHeader(item?.title||'Open media','Space · Play / pause     S · Skip 90 seconds'),
    el('div',{class:'modal-body'},video,msg,
    el('div',{class:'toolbar'},castButton,castRemoteBtn,castStatus),castPanel,
    item?el('div',{class:'toolbar'},next,subStatus,button('−0.5 s',()=>shift(-0.5)),button('+0.5 s',()=>shift(0.5))):null,
    item?null:el('div',{class:'toolbar'},url,button('Play URL',()=>load(null))),
    item?null:el('label',{class:'field'},'Local file',file),el('details',null,el('summary',{text:'Load other subtitles'}),subs),
    item?el('details',{ontoggle:(ev)=>{if(ev.target.open)loadChoices()}},el('summary',{text:'Choose subtitles'}),choices):null,
    el('details',null,el('summary',{text:'Translate current subtitles'}),el('div',{class:'field'},aiStatus,el('label',{class:'field'},'Translate to',language),translate)),
    el('div',{class:'toolbar'},'Intro skip',mode,skipButton,undo)
    )),{dismissible:false});
  const closeStream=()=>{
    if(castState)fetch(apiUrl('/cast/stop'),{method:'POST',keepalive:true,headers:{'Content-Type':'application/json',Authorization:'Bearer '+state.token},body:JSON.stringify({sessionId:castState.id})}).catch(()=>{});
    if(ticket)fetch(apiUrl('/web/close/'+ticket),{method:'POST',keepalive:true,headers:{Authorization:'Bearer '+state.token}}).catch(()=>{});
  };
  window.addEventListener('pagehide',closeStream);
  document.addEventListener('keydown',keys);
  video.tabIndex=0;
  video.focus({preventScroll:true});
  // The player gets its own history entry, so Back closes it and stays on the page underneath.
  const page=location.href;
  window.history.pushState({player:true},'');
  const back=()=>closeModal();
  window.addEventListener('popstate',back);
  const observer=new MutationObserver(()=>{
    if(card.isConnected)return;
    window.removeEventListener('popstate',back);
    if(window.history.state?.player)window.history.back();
    observer.disconnect();window.removeEventListener('pagehide',closeStream);document.removeEventListener('keydown',keys);release();stop();castRemote.remove();if(trackURL)URL.revokeObjectURL(trackURL);
    saved.then(()=>window.dispatchEvent(new Event('atlasmedia:played')));
    if(onClose&&location.href===page&&!modalRoot.childNodes.length)onClose(saved);
  });
  observer.observe(modalRoot,{childList:true});
  if(item)autoPlay();
}
`;

/** Styles for the iPhone-sized cast remote overlay, shared by the web player and console. */
export const PLAYER_EXTRA_CSS = String.raw`
.cast-remote{position:fixed;inset:0;z-index:90;display:flex;align-items:center;justify-content:center;background:rgba(5,3,10,.78);-webkit-backdrop-filter:blur(24px) saturate(140%);backdrop-filter:blur(24px) saturate(140%);font-family:-apple-system,BlinkMacSystemFont,"SF Pro Display","Segoe UI",Roboto,system-ui,sans-serif;color:#f8f5ff;overflow:hidden}
.cast-remote[hidden]{display:none!important}
.cast-remote-shell{position:relative;display:flex;flex-direction:column;width:100%;height:100dvh;max-height:none;padding:calc(18px + env(safe-area-inset-top)) 22px calc(22px + env(safe-area-inset-bottom));box-sizing:border-box;background:radial-gradient(circle at 50% -10%,#4a2b8a 0%,#1c1236 46%,#080510 100%);overflow-y:auto;-webkit-overflow-scrolling:touch}
.cast-remote-shell::before{content:"";position:absolute;inset:0;pointer-events:none;background:radial-gradient(circle at 85% 18%,rgba(198,171,255,.16),transparent 38%),radial-gradient(circle at 10% 72%,rgba(123,92,255,.12),transparent 42%)}
@media(min-width:560px){
  .cast-remote{padding:24px}
  .cast-remote-shell{max-width:400px;height:min(830px,calc(100dvh - 48px));border:1px solid rgba(255,255,255,.13);border-radius:46px;box-shadow:0 45px 110px rgba(0,0,0,.72),inset 0 1px 0 rgba(255,255,255,.12)}
}
.cast-remote-top,.cast-remote-hero,.cast-remote-progress,.cast-remote-controls,.cast-remote-actions,.cast-remote-bottom{position:relative;z-index:1}
.cast-remote-top{display:flex;align-items:center;justify-content:space-between;gap:12px}
.cast-remote-device{display:inline-flex;align-items:center;gap:9px;min-width:0;padding:9px 14px;border-radius:999px;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.12);font-size:13px;font-weight:600;letter-spacing:.01em}
.cast-remote-device-name{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:220px}
.cast-remote-dot{width:8px;height:8px;border-radius:50%;background:#63e6b0;box-shadow:0 0 12px rgba(99,230,176,.85);flex:none}
.cast-remote-icon{display:grid;place-items:center;width:44px;height:44px;padding:0;border-radius:50%;border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.07);color:#f8f5ff;cursor:pointer;-webkit-tap-highlight-color:transparent}
.cast-remote-icon svg{width:22px;height:22px}
.cast-remote-hero{display:flex;flex-direction:column;align-items:center;text-align:center;margin:8vh 0 4vh;flex:none}
@media(max-height:680px){.cast-remote-hero{margin:3vh 0 2vh}.cast-remote-orb{width:104px!important;height:104px!important}}
.cast-remote-orb{display:grid;place-items:center;width:138px;height:138px;border-radius:50%;background:linear-gradient(145deg,rgba(198,171,255,.32),rgba(82,55,169,.34));border:1px solid rgba(255,255,255,.22);box-shadow:0 24px 60px rgba(70,35,150,.55),inset 0 1px 0 rgba(255,255,255,.28);margin-bottom:26px}
.cast-remote-orb svg{width:58px;height:58px;filter:drop-shadow(0 8px 18px rgba(0,0,0,.35))}
.cast-remote-title{font-size:23px;line-height:1.22;font-weight:750;letter-spacing:-.02em;max-width:330px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.cast-remote-sub{margin-top:8px;font-size:13px;line-height:1.35;color:rgba(248,245,255,.62);max-width:300px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.cast-remote-progress{margin-top:auto;padding-top:10px}
.cast-remote-slider{-webkit-appearance:none;appearance:none;width:100%;height:34px;margin:0;background:transparent;cursor:pointer;touch-action:pan-y}
.cast-remote-slider::-webkit-slider-runnable-track{height:6px;border-radius:999px;background:linear-gradient(90deg,#d8c6ff 0%,#d8c6ff var(--p,0%),rgba(255,255,255,.16) var(--p,0%),rgba(255,255,255,.16) 100%)}
.cast-remote-slider::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:20px;height:20px;margin-top:-7px;border-radius:50%;background:#fff;border:0;box-shadow:0 3px 12px rgba(0,0,0,.45)}
.cast-remote-slider::-moz-range-track{height:6px;border-radius:999px;background:rgba(255,255,255,.16)}
.cast-remote-slider::-moz-range-progress{height:6px;border-radius:999px;background:#d8c6ff}
.cast-remote-slider::-moz-range-thumb{width:20px;height:20px;border:0;border-radius:50%;background:#fff;box-shadow:0 3px 12px rgba(0,0,0,.45)}
.cast-remote-times{display:flex;justify-content:space-between;margin-top:2px;font-size:12px;font-variant-numeric:tabular-nums;color:rgba(248,245,255,.58);letter-spacing:.02em}
.cast-remote-controls{display:flex;align-items:center;justify-content:center;gap:28px;margin:22px 0 16px}
.cast-remote-side,.cast-remote-play{display:grid;place-items:center;padding:0;border-radius:50%;border:1px solid rgba(255,255,255,.13);cursor:pointer;-webkit-tap-highlight-color:transparent;transition:transform .12s ease,background .15s ease}
.cast-remote-side{width:58px;height:58px;background:rgba(255,255,255,.08);color:#f8f5ff}
.cast-remote-side svg{width:25px;height:25px}
.cast-remote-play{width:88px;height:88px;border:0;background:linear-gradient(145deg,#ffffff,#d9c7ff);color:#1b102e;box-shadow:0 16px 38px rgba(160,128,255,.42)}
.cast-remote-play svg{width:34px;height:34px}
.cast-remote-side:active,.cast-remote-play:active,.cast-remote-icon:active,.cast-remote-pill:active,.cast-remote-stop:active{transform:scale(.94)}
.cast-remote-actions{display:flex;align-items:center;justify-content:center;gap:10px;min-height:44px;margin-bottom:10px}
.cast-remote-pill{padding:10px 18px;border-radius:999px;border:1px solid rgba(198,171,255,.35);background:rgba(198,171,255,.14);color:#f3edff;font-size:13px;font-weight:650;cursor:pointer;-webkit-tap-highlight-color:transparent}
.cast-remote-pill[hidden]{display:none!important}
.cast-remote-bottom{margin-top:auto;display:flex;flex-direction:column;gap:10px}
.cast-remote-state{text-align:center;font-size:12px;color:rgba(248,245,255,.56);font-variant-numeric:tabular-nums;min-height:16px}
.cast-remote-stop{width:100%;min-height:52px;border-radius:16px;border:1px solid rgba(255,141,150,.28);background:rgba(255,141,150,.1);color:#ffc8cd;font-size:15px;font-weight:650;cursor:pointer;-webkit-tap-highlight-color:transparent}
@media(prefers-reduced-motion:reduce){.cast-remote *{transition:none!important}}
`;
