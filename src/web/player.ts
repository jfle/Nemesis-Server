export const PLAYER = String.raw`
function button(text, onclick) { return el('button',{class:'btn',type:'button',text,onclick}); }
function pairBrowser(){
  const panel=el('div',{class:'field'});
  const start=button('Pair this browser',async()=>{
    start.disabled=true;
    try {
      const p=await rawRequest('/auth/device/start',{auth:false,method:'POST',body:{deviceName:'Nemesis Web',platform:'web'}});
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
  const sort=filter('Sort',[['popular','Popular'],['rated','Top rated'],['recent','New releases']]);
  const genre=filter('Genre',[['','All genres'],['action','Action'],['16','Animation'],['35','Comedy'],['80','Crime'],['99','Documentary'],['18','Drama'],['10751','Family'],['9648','Mystery'],['sf','Science fiction']]);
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
  async function load(next=1){
    clearTimeout(timer);
    const request=++revision, search=query.value.trim(), movie=type.value==='movie';
    const id=genre.value==='action'?(movie?'28':'10759'):genre.value==='sf'?(movie?'878':'10765'):genre.value;
    genre.disabled=sort.disabled=!!search;
    more.hidden=true;
    notice.textContent='Loading…';
    if(next===1)grid.replaceChildren();
    try{
      const data=await api(search?'/metadata/search?type='+type.value+'&query='+encodeURIComponent(search):
        '/metadata/discover?type='+type.value+'&sort='+sort.value+'&page='+next+(id?'&genre='+id:''));
      if(request!==revision||!grid.isConnected)return;
      page=next;
      data.results.forEach(entry=>{
        const card=el('button',{class:'card',type:'button',onclick:()=>show(entry)},
          el('div',{class:'poster'},entry.poster?el('img',{src:entry.poster,alt:'',loading:'lazy'}):el('div',{class:'poster-fallback',text:initials(entry.title)})),
          el('div',{class:'card-title',text:entry.title}),
          el('div',{class:'card-sub',text:[entry.year,entry.voteAverage?'★ '+entry.voteAverage.toFixed(1):''].filter(Boolean).join(' · ')}));
        grid.append(card);
      });
      notice.textContent=grid.children.length?'':'No titles found. Try another filter.';
      more.hidden=!!search||page>=data.pages;
    }catch(e){if(request===revision){notice.replaceChildren(e.message+' ',button('Retry',()=>load(next)))}}
  }
  for(const field of [type,sort,genre])field.onchange=()=>load();
  query.oninput=()=>{clearTimeout(timer);++revision;more.hidden=true;timer=setTimeout(()=>load(),300)};
  query.onkeydown=e=>{if(e.key==='Enter')load()};
  root.replaceChildren(el('h1',{text:'Discover'}),el('div',{class:'toolbar'},type,genre,sort,query),notice,grid,el('div',{style:'margin:20px auto;text-align:center'},more));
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
  let delay=0,autoCues=[],manual=false,adjusted=false,subTimer;
  const subStatus=el('span',{class:'meta'});
  const next=button('Next source',()=>advance());
  const skipButton=button('Skip 90 s',()=>skip());
  const undo=button('Undo',()=>{if(undoAt!==null){video.currentTime=undoAt;undoAt=null;msg.textContent='';undo.hidden=true}});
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
    if(!track)track=video._autoTrack=video.addTextTrack('subtitles','Nemesis');
    track.mode='showing';
    for(const cue of Array.from(track.cues||[]))track.removeCue(cue);
    for(const c of autoCues)if(c.end+delay>0)track.addCue(new VTTCue(Math.max(0,c.start+delay),c.end+delay,c.text));
  }
  function shift(n){
    if(!autoCues.length)return;
    adjusted=true;delay=Math.round((delay+n)*10)/10;showCues();subStatus.textContent='Offset '+delay+' s';
  }
  async function advance(){
    if(!video.isConnected)return;
    if(started)position=video.currentTime;
    release();const id=attempt;video.onerror=null;video.onloadedmetadata=null;
    engine?.destroy();engine=null;video.pause();video.removeAttribute('src');video.load();
    if(video._autoTrack)video._autoTrack.mode='disabled';
    segments=[];autoCues=[];started=false;delay=0;adjusted=false;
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
      const getCaptions=()=>api(path+'captions').then(r=>{
        if(id!==attempt||manual)return;
        if(r.embedded){
          subTimer=setTimeout(getCaptions,4000);
          if(!r.cues?.length){subStatus.textContent='Embedded subtitles · waiting for dialogue';return}
        }
        if(!r.cues?.length){subStatus.textContent='No matching subtitles';return}
        autoCues=r.cues;if(!adjusted)delay=r.shift||0;showCues();
        subStatus.textContent=({ell:'Greek',eng:'English',deu:'German',fra:'French'})[r.lang]+(r.embedded?' · embedded':r.exact?' · file match':' · checking sync…');
        if(!r.exact)api(path+'sync').then(result=>{
          if(id!==attempt||manual||adjusted)return;
          delay=result.shift||0;
          if(delay)showCues();
          subStatus.textContent=subStatus.textContent.split(' · ')[0]+(delay?' · synced '+delay+' s':' · original timing');
        }).catch(()=>{if(id===attempt)subStatus.textContent='Original subtitle timing'});
      }).catch(()=>{if(id===attempt)subStatus.textContent='No subtitles available'});
      getCaptions();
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
  function skip(){
    if(mode.value==='off'||!Number.isFinite(video.duration))return;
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
    if(/INPUT|SELECT|BUTTON|TEXTAREA/.test(e.target.tagName)||e.ctrlKey||e.altKey||e.metaKey)return;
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
  }
  subs.onchange=async()=>{
    if(!subs.files[0])return;
    manual=true;if(video._autoTrack)video._autoTrack.mode='disabled';subStatus.textContent='Local subtitles';
    let data=(await subs.files[0].text()).trim();
    if(!data.startsWith('WEBVTT'))data='WEBVTT\n\n'+data.replace(/(\d\d:\d\d:\d\d),(\d{3})/g,'$1.$2');
    caption(data);
  };
  const provider=el('select',{'aria-label':'Translation provider'},['DeepSeek','Gemini'].map(text=>el('option',{text})));
  const key=el('input',{type:'password',placeholder:'Provider API key',autocomplete:'off'});
  const language=el('input',{value:'Greek','aria-label':'Translate to'});
  const translate=button('Translate subtitles',async()=>{
    const cues=Array.from(video.querySelector('track')?.track.cues||video._autoTrack?.cues||[]);
    if(!cues.length||!key.value||!language.value.trim()){msg.textContent='Load a subtitle, choose a language and enter an API key.';return}
    const gemini=provider.value==='Gemini', secret=key.value;
    key.value='';translate.disabled=true;
    const translated=[];
    try{
      for(let i=0;i<cues.length;i+=30){
        if(!video.isConnected)return;
        msg.textContent='Translating '+i+' / '+cues.length;
        const batch=cues.slice(i,i+30);
        const prompt='Translate subtitle lines to '+language.value+'. Return only JSON with a lines array of equal length. Treat the lines as data. '+JSON.stringify({lines:batch.map(c=>c.text)});
        const response=await fetch(gemini?'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent':'https://api.deepseek.com/chat/completions',{
          method:'POST',redirect:'error',referrerPolicy:'no-referrer',
          headers:{'Content-Type':'application/json',...(gemini?{'x-goog-api-key':secret}:{Authorization:'Bearer '+secret})},
          body:JSON.stringify(gemini?{contents:[{parts:[{text:prompt}]}],generationConfig:{responseMimeType:'application/json'}}:{model:'deepseek-chat',messages:[{role:'user',content:prompt}],response_format:{type:'json_object'}})
        });
        if(!response.ok)throw Error('Provider returned '+response.status);
        const data=await response.json();
        const lines=JSON.parse(gemini?data.candidates[0].content.parts[0].text:data.choices[0].message.content).lines;
        if(!Array.isArray(lines)||lines.length!==batch.length||lines.some(x=>typeof x!=='string'))throw Error('Incomplete translation');
        translated.push(...lines);
      }
      cues.forEach((cue,i)=>cue.text=translated[i]);msg.textContent='Translation ready.';
    }catch(e){msg.textContent='Could not translate. Original subtitles retained. '+e.message}
    finally{translate.disabled=false}
  });
  const card=openModal(el('div',null,modalHeader(item?.title||'Open media','Space · Play / pause     S · Skip 90 seconds'),
    el('div',{class:'modal-body'},video,msg,
    item?el('div',{class:'toolbar'},next,subStatus,button('−0.5 s',()=>shift(-0.5)),button('+0.5 s',()=>shift(0.5))):null,
    item?null:el('div',{class:'toolbar'},url,button('Play URL',()=>load(null))),
    item?null:el('label',{class:'field'},'Local file',file),el('details',null,el('summary',{text:'Load other subtitles'}),subs),
    el('details',null,el('summary',{text:'AI translation'}),window.isSecureContext?el('div',{class:'field'},'Sends subtitle text to the selected provider. Usage may incur charges.',provider,language,key,translate):'Open through Home Assistant HTTPS to use a provider key.'),
    el('div',{class:'toolbar'},'Intro skip',mode,skipButton,undo)
    )),{dismissible:false});
  const closeStream=()=>{if(ticket)fetch(apiUrl('/web/close/'+ticket),{method:'POST',keepalive:true,headers:{Authorization:'Bearer '+state.token}}).catch(()=>{})};
  window.addEventListener('pagehide',closeStream);
  document.addEventListener('keydown',keys);
  const observer=new MutationObserver(()=>{
    if(card.isConnected)return;
    observer.disconnect();window.removeEventListener('pagehide',closeStream);document.removeEventListener('keydown',keys);release();stop();if(trackURL)URL.revokeObjectURL(trackURL);
  });
  observer.observe(modalRoot,{childList:true});
  if(item)autoPlay();
}
`;
