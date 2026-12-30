import type { App } from '../http/context.js';
import { requireAuth } from '../http/middleware.js';
import { randomBytes } from 'node:crypto';
import { readFileSync, mkdtempSync, existsSync, rmSync, readdirSync, unlinkSync, openSync, closeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import { get } from 'node:https';
import { lookup } from 'node:dns/promises';
import { createServer, type IncomingMessage } from 'node:http';
import ipaddr from 'ipaddr.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { captions, markers, sync, parse, sources, embeddedCues, preferredSubtitleIndex, TEXT_CODECS, LANGUAGE_NAMES, type Plan, type Source } from './tracks.js';
import { translator as sharedTranslator } from '../ai/shared.js';
import { logError, logEvent } from '../logs/index.js';
const translatorOf=()=>sharedTranslator();

const run=promisify(execFile);
const token=()=>randomBytes(24).toString('hex');
export type Entry={url:string, filename:string, id:string, type:string, expires:number, local:string, profile:string,
  duration?:number, tracks?:any[], folder?:string, child?:ChildProcess, first?:number, latest?:number, probe?:Promise<void>, subtitle?:Promise<Plan>,nativeIndex?:number,alignment?:ReturnType<typeof sync>,lastSegment?:number,
  pool?:Promise<Source[]>, poolFailed?:boolean, translated?:Map<string,string>, translating?:boolean, failures?:number, retryAt?:number, stopped?:boolean, hardware?:boolean, software?:boolean, hdOnly?:boolean};
const entries=new Map<string,Entry>();
export function clear(e:Entry){
  // Forget the process before it exits, so stopping it on purpose is not mistaken for a failed conversion.
  const child=e.child;e.child=undefined;
  child?.kill('SIGKILL');
  if(e.folder)rmSync(e.folder,{recursive:true,force:true});
  e.folder=undefined;
}
setInterval(()=>{for(const [k,e] of entries)if(e.expires<Date.now()){clear(e);entries.delete(k)}else if(e.child&&Date.now()-(e.lastSegment||0)>120000)clear(e)},30000).unref();

// Resolve every redirect independently and pin the outgoing connection to a public address.
async function request(raw:string,range?:string,depth=0):Promise<IncomingMessage>{
  const u=new URL(raw);
  if(depth>6||u.protocol!=='https:'||u.port||u.username||u.password)throw Error();
  const {address}=await lookup(u.hostname,{family:4});
  if(ipaddr.process(address).range()!=='unicast')throw Error();
  const r=await new Promise<IncomingMessage>((resolve,reject)=>{
    let response:IncomingMessage|undefined;
    const req=get(u,{agent:false,family:4,lookup:(_h,_o,cb)=>cb(null,address,4),
      headers:{'user-agent':'Mozilla/5.0 AtlasMedia/1.0',...(range?{range}:{})}},res=>{response=res;resolve(res)});
    // A paused transcoder stops reading, so silence is expected then. Keep the source open and check again later.
    req.setTimeout(18000,()=>{if(response?.isPaused())req.socket?.setTimeout(18000);else req.destroy(Error())});
    req.on('error',reject);
  });
  if(r.headers.location&&[301,302,303,307,308].includes(r.statusCode!)){
    r.destroy();return request(new URL(r.headers.location,u).href,range,depth+1);
  }
  if(![200,206].includes(r.statusCode!)){r.destroy();throw Error()}
  return r;
}
export async function bounded(raw:string,range?:string,limit=2000000){
  const res=await request(raw,range);
  const chunks:Buffer[]=[];let total=0;
  for await(const buf of res){total+=buf.length;if(total>limit)throw Error();chunks.push(buf)}
  return {bytes:Buffer.concat(chunks),size:Number(res.headers['content-range']?.split('/')[1])};
}
let sourcePortPromise:Promise<number>|null=null;
function sourcePort(){
  return sourcePortPromise??=(new Promise<number>((resolve,reject)=>{
    const server=createServer(async(req,res)=>{
      const e=entries.get(req.url?.slice(1)||'');
      if(!e){res.writeHead(404).end();return}
      try{
        const data=await request(e.url,req.headers.range);
        for(const field of ['content-length','content-range','accept-ranges','content-type']){
          if(data.headers[field])res.setHeader(field,data.headers[field]!);
        }
        res.statusCode=data.statusCode!;
        res.on('close',()=>data.destroy());
        data.on('error',()=>res.destroy());data.pipe(res);
      }catch{res.writeHead(502).end()}
    });
    server.once('error',reject);
    server.listen(0,'127.0.0.1',()=>{
      const addr=server.address();
      if(!addr||typeof addr==='string')reject(Error('Stream relay address unavailable'));
      else resolve(addr.port);
    });
    server.unref();
  }));
}
const largeVideo=(tracks?:any[])=>!!tracks?.some(t=>t.codec_type==='video'&&(t.width>1920||t.height>1088));
function probe(e:Entry){
  return e.probe??=(async()=>{
    const {stdout}=await run(process.env.FFPROBE||'ffprobe',['-v','error','-protocol_whitelist','tcp,http',
      '-format_whitelist','matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,avi,mpegts,mpeg','-analyzeduration','3000000','-probesize','4000000',
      '-show_entries','format=duration:stream=index,codec_type,codec_name,pix_fmt,width,height:stream_tags=language,title:stream_disposition=forced','-of','json',e.local],{timeout:30000});
    const result=JSON.parse(stdout);const duration=Number(result.format?.duration);
    if(!(duration>5&&duration<43200)||!result.streams.some((t:any)=>t.codec_type==='video'))throw Error();
    if(e.hdOnly&&largeVideo(result.streams))throw Error('Stream is above 1080p');
    e.duration=duration;e.tracks=result.streams;
    e.nativeIndex=preferredSubtitleIndex(e.tracks!);
  })();
}
const seconds=6;
function playlist(d:number){
  let s='#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:6\n#EXT-X-PLAYLIST-TYPE:VOD\n';
  for(let i=0;i*seconds<d;i++)s+='#EXTINF:'+Math.min(seconds,d-i*seconds).toFixed(3)+',\n'+i+'.ts\n';
  return s+'#EXT-X-ENDLIST\n';
}
/** Finished segments kept ready beyond the newest one requested (60 seconds). */
const AHEAD=10;
/** Watched segments kept, so a cast can start at the viewer's position after the browser has buffered past it. */
const BEHIND=12;
/**
 * Transcode settings that stay faster than real time on a Raspberry Pi 5. Output is always 8-bit, because browsers and
 * most Cast devices cannot decode 10-bit H.264, and the bitrate is capped. The picture is at most 1920 wide. 4K sources
 * without hardware decoding get 854 wide and cheaper decoding, since decoding alone then takes most of the processor.
 */
export function videoSettings(track?:{width?:number,height?:number,pix_fmt?:string},hardware=false){
  const large=!hardware&&((track?.width||0)>2048||(track?.height||0)>1200);
  const [width,crf,rate]=large?[854,24,2]:[1920,23,6];
  // Asking for hardware frames makes FFmpeg stop when the decoder is unavailable. Otherwise it would silently decode in
  // software with these heavier settings, which is slower than real time for 4K.
  const download=hardware?'hwdownload,format='+(track?.pix_fmt||'yuv420p')+',':'';
  return {
    input:hardware?['-hwaccel','drm','-hwaccel_output_format','drm_prime']:['-threads','4',...(large?['-skip_loop_filter','all','-skip_frame','noref']:[])],
    output:['-vf',download+'fps=24,scale=min('+width+'\\,iw):-2:flags=fast_bilinear,format=yuv420p','-c:v','libx264','-preset','ultrafast',
      '-crf',String(crf),'-maxrate',rate+'M','-bufsize',rate*2+'M','-threads','4'],
  };
}
/** Formats the Raspberry Pi 5 decoder accepts: 8-bit and 10-bit 4:2:0 HEVC. */
export function hardwareTrack(track?:{codec_name?:string,pix_fmt?:string}){
  return track?.codec_name==='hevc'&&['yuv420p','yuv420p10le'].includes(track.pix_fmt||'');
}
/** Path of the FFmpeg build that can use the Raspberry Pi decoder, when this machine has one the add-on may open. */
function hardwareFfmpeg(){
  const binary=process.env.FFMPEG_RPI||'/opt/ffmpeg-rpi/ffmpeg',names=process.env.V4L_NAMES||'/sys/class/video4linux';
  try{
    if(!existsSync(binary))return;
    const device=readdirSync(names).find(x=>readFileSync(join(names,x,'name'),'utf8').trim()==='rpi-hevc-dec');
    if(!device)return;
    closeSync(openSync('/dev/'+device,'r+'));
    return binary;
  }catch{return}
}
/** Starts converting at segment n. If the hardware decoder fails, the same position is converted again in software. */
export function transcode(e:Entry,n:number,dir:string){
  const english=e.tracks?.find(t=>t.codec_type==='audio'&&t.tags?.language==='eng');
  const track=e.tracks?.find(t=>t.codec_type==='video');
  const binary=e.software||!hardwareTrack(track)?undefined:hardwareFfmpeg();
  const video=videoSettings(track,!!binary);
  const child=spawn(binary||process.env.FFMPEG||'ffmpeg',['-nostdin','-v','error','-protocol_whitelist','tcp,http',
    '-reconnect','1','-reconnect_streamed','1','-reconnect_delay_max','5',
    '-ss',String(n*seconds),...video.input,'-i',e.local,'-map','0:v:0','-map',english?'0:'+english.index:'0:a:0?',
    '-sn',...video.output,
    '-g','144','-keyint_min','144','-sc_threshold','0','-c:a','aac','-ac','2','-b:a','160k',
    '-output_ts_offset',String(n*seconds),'-f','hls','-hls_time','6','-start_number',String(n),'-hls_flags','temp_file',
    '-hls_segment_filename',join(dir,'%d.ts'),join(dir,'index.m3u8'),
    ...(e.nativeIndex===undefined?[]:['-map','0:'+e.nativeIndex,'-c:s','srt','-flush_packets','1','-f','srt',join(dir,'embedded.srt')])],{stdio:'ignore'});
  e.child=child;e.hardware=!!binary;
  if(binary)logEvent('stream','info','Hardware video decoding started',{id:e.id,segment:n});
  const failed=(error:unknown)=>{
    if(e.child!==child)return;
    e.child=undefined;
    if(!binary){logError('stream','FFmpeg stopped with an error',error,{id:e.id,segment:n});return}
    e.software=true;
    logEvent('stream','warn','Hardware video decoding failed, using software',{id:e.id,segment:n,error:String(error)});
    // Nothing finished yet: the viewer is still waiting for this position. Otherwise the next request restarts it.
    if(!existsSync(join(dir,n+'.ts')))transcode(e,n,dir);
  };
  child.on('error',failed);
  child.on('exit',(code,signal)=>{if(code!==0)failed(Error('exit '+(code??signal)))});
  let paused=false;
  const monitor=setInterval(()=>{
    if(e.child!==child||child.exitCode!==null||child.signalCode){clearInterval(monitor);return}
    try{
      const files=readdirSync(dir).filter(x=>x.endsWith('.ts'));
      for(const f of files)if(parseInt(f)<e.latest!-BEHIND)unlinkSync(join(dir,f));
      const ahead=files.some(x=>parseInt(x)>e.latest!+AHEAD);
      if(paused!==ahead&&process.platform!=='win32'){child.kill(ahead?'SIGSTOP':'SIGCONT');paused=ahead}
    }catch{clearInterval(monitor)}
  },500);monitor.unref();
}
async function segment(e:Entry,n:number){
  if(!e.duration||n*seconds>=e.duration)throw Error();
  const previous=e.latest??0;e.latest=n;e.lastSegment=Date.now();
  const ready=!!e.folder&&existsSync(join(e.folder,n+'.ts'));
  if(!ready&&(!e.child||n<e.first!||n+3<previous||n>e.first!+3&&!existsSync(join(e.folder!,String(n-3)+'.ts')))){
    const active=[...entries.values()].filter(x=>x.child&&x!==e);
    if(active.length>=2)throw Error();
    clear(e);
    const dir=mkdtempSync(join(tmpdir(),'nemesis-'));
    e.folder=dir;e.first=n;
    transcode(e,n,dir);
  }
  const dir=e.folder!,file=join(dir,n+'.ts');
  for(let i=0;i<320&&dir===e.folder;i++){
    if(existsSync(file))return readFileSync(file);
    if(!e.child||e.child.exitCode!==null)break;
    await sleep(100);
  }
  // A decoder that hangs never exits, so give up on it here and let the next request use software.
  if(e.hardware&&e.child&&dir===e.folder&&e.latest===n){
    e.software=true;clear(e);
    logEvent('stream','warn','Hardware video decoding stalled, using software',{id:e.id,segment:n});
  }
  logEvent('stream','warn','FFmpeg segment unavailable',{id:e.id,segment:n,profile:e.profile});
  throw Error();
}
/** Whether a stream's labels say it is above 1080p. The file name decides first; "UHD BluRay 1080p" is a 1080p file. */
export function aboveHd(...labels:unknown[]){
  for(const label of labels){
    const text=String(label||'');
    if(/(?<![a-z0-9])(?:1080|720|576|540|480|360)[pi](?![a-z0-9])/i.test(text))return false;
    if(/(?<![a-z0-9])(?:4320p?|2160p?|1440p|[48]k|uhd)(?![a-z0-9])/i.test(text))return true;
  }
  return false;
}
function score(label:string){
  return (/⚡|cached|\[RD\+\]/i.test(label)?30:0)+(/1080/.test(label)?20:/720/.test(label)?15:0)+
    (/264|avc/i.test(label)?25:0)-(/2160|4k|hdr|remux|dolby.vision/i.test(label)?50:0)-(/camrip|hdcam|telesync/i.test(label)?100:0);
}
/**
 * Browser playback uses one stream source: the user's AIOStreams (or similar
 * aggregator) manifest link from the add-on settings. The aggregator does the
 * combining and ranking; this server builds no provider links of its own.
 */
type StreamCandidate={url:string,filename:string,score:number,aboveHd:boolean};
async function streamCandidates(type:string,key:string):Promise<StreamCandidate[]>{
  const providers=streamSource();
  if(!providers.length)return [];
  const groups=await Promise.all(providers.map(async (manifest,index)=>{
    try{
      const res=await fetch(manifest.replace(/\/manifest\.json$/,'')+'/stream/'+type+'/'+key+'.json',
        {signal:AbortSignal.timeout(10500),redirect:'error'});
      const a=(await res.json() as any).streams;
      return Array.isArray(a)?a.filter(s=>typeof s.url==='string'&&s.url.startsWith('https://')).map(s=>{
        const filename=String(s.behaviorHints?.filename||'');
        return {url:s.url as string,filename,score:score([filename,s.name,s.title,s.description].join(' ')),
          aboveHd:aboveHd(filename,s.name,s.title,s.description)};
      }):[];
    }catch(error){
      logEvent('stream','warn','Stream source lookup failed',{type,key,provider:index,error:error instanceof Error?error.message:String(error)});
      return [];
    }
  }));
  const out:StreamCandidate[]=[];const seen=new Set<string>();
  for(const source of groups.flat().sort((a,b)=>b.score-a.score)){
    if(seen.has(source.url))continue;
    seen.add(source.url);out.push(source);
  }
  return out;
}
function addEntries(candidates:StreamCandidate[],key:string,type:string,profileId:string,port:number,limit:number,hdOnly=false){
  const sources:string[]=[];
  for(const source of candidates){
    if(entries.size>=500||sources.length>=limit)break;
    const t=token();sources.push(t);
    entries.set(t,{url:source.url,filename:source.filename,id:key,type,local:'http://127.0.0.1:'+port+'/'+t,expires:Date.now()+900000,profile:profileId,hdOnly});
  }
  return sources;
}
export function closeEntry(ticket:string){
  const e=entries.get(ticket);
  if(e){clear(e);entries.delete(ticket)}
}
export function entryOpen(ticket:string){
  const e=entries.get(ticket);
  return !!e&&e.expires>=Date.now();
}
export function streamSource():string[]{
  let raw=(process.env.AIOSTREAMS_URL||'').trim();
  if(!raw)return [];
  if(raw.startsWith('stremio://'))raw='https://'+raw.slice('stremio://'.length);
  try{
    const u=new URL(raw);
    if(u.protocol!=='https:' || u.username || u.password)return [];
    if (/^\/stremio\/[^/]+\/[^/]+\/configure\/?$/.test(u.pathname)) {
      u.pathname=u.pathname.replace(/\/configure\/?$/, '/manifest.json');
      u.search=''; u.hash='';
    }
    if(u.search || u.hash)return [];
    if(!u.pathname.endsWith('/manifest.json'))u.pathname=u.pathname.replace(/\/+$/,'')+'/manifest.json';
    return [u.href];
  }catch{return []}
}
async function canTranslate(e:Entry){
  const ai=translatorOf();if(!ai)return false;
  try{return (await ai.summary(e.profile,false)).configured}catch{return false}
}
const key=(c:{start:number,text:string})=>c.start.toFixed(2)+'|'+c.text;
/**
 * Translates a subtitle into Greek on the server while it plays: the lines from the viewer's position first, 60 at a
 * time, one request at a time. Returns what is translated so far; the browser asks again every few seconds.
 */
function translateLive(e:Entry,source:{start:number,end:number,text:string}[],at:number){
  const done=e.translated??=new Map();
  const cues=source.filter(c=>done.has(key(c))).map(c=>({...c,text:done.get(key(c))!}));
  const missing=source.filter(c=>!done.has(key(c)));
  if(e.stopped)return {cues,pending:false,failed:cues.length===0};
  const ai=translatorOf();
  if(missing.length&&!e.translating&&ai&&Date.now()>=(e.retryAt||0)){
    const batch=[...missing.filter(c=>c.end>=at-5),...missing.filter(c=>c.end<at-5)].slice(0,60);
    e.translating=true;
    ai.translate(e.profile,batch.map(c=>c.text),'Greek',AbortSignal.timeout(110000))
      .then(lines=>{batch.forEach((c,i)=>done.set(key(c),lines[i]!));e.failures=0;e.retryAt=0})
      .catch(error=>{
        // Permanent provider errors stop this subtitle; dropped connections and rate limits keep retrying with
        // backoff while the player polls, like the Android player's built-in translation.
        const status=Number((error as {status?:unknown}|null)?.status);
        const permanent=Number.isInteger(status)&&status>=400&&status<500&&status!==408&&status!==429;
        if(permanent){
          e.stopped=true;
          logEvent('translation','error','Live subtitle translation stopped',{
            id:e.id,profile:e.profile,batch:batch.length,status,
            error:error instanceof Error?error.message:String(error),
          });
        }else{
          e.failures=(e.failures||0)+1;
          const retryInMs=Math.min(30_000,2_000*2**Math.min(e.failures-1,4));
          e.retryAt=Date.now()+retryInMs;
          logEvent('translation',(e.failures>=3?'error':'warn'),'Live subtitle translation batch failed',{
            id:e.id,profile:e.profile,batch:batch.length,failures:e.failures,retryInMs,
            error:error instanceof Error?error.message:String(error),
          });
        }
      })
      .finally(()=>{e.translating=false});
  }
  return {cues,pending:missing.length>0&&!e.stopped,failed:!!e.stopped&&cues.length===0};
}
function poolFor(e:Entry){
  return e.pool??=sources(e,bounded).catch(()=>{e.poolFailed=true;return [] as Source[]});
}
/** What the viewer can choose by hand: the video's own text subtitles and the OpenSubtitles results. */
async function options(e:Entry){
  const pool=await poolFor(e);
  const own=(e.tracks||[]).filter(t=>t.codec_type==='subtitle'&&TEXT_CODECS.includes(t.codec_name)).map(t=>({
    index:t.index as number,lang:String(t.tags?.language||'und'),label:String(t.tags?.title||''),active:t.index===e.nativeIndex}));
  const byLang=new Map<string,number>();
  const online=pool.map((s,i)=>({i,lang:s.lang,name:LANGUAGE_NAMES[s.lang]||s.lang,label:s.label,exact:s.exact}))
    .filter(s=>{const n=byLang.get(s.lang)||0;byLang.set(s.lang,n+1);return n<4}).slice(0,40);
  return {embedded:own,online,translate:await canTranslate(e),onlineFailed:!!e.poolFailed};
}
/** A choice from [options]: "embedded:<stream index>" or "online:<result number>", optionally translated into Greek. */
function choose(e:Entry,choice:string,translate:boolean){
  const [kind,raw]=choice.split(':');const n=Number(raw);
  if(!Number.isInteger(n)||n<0)return;
  e.alignment=undefined;e.translated=undefined;e.failures=0;e.retryAt=0;e.stopped=false;
  if(kind==='embedded'){
    const track=(e.tracks||[]).find(t=>t.index===n&&t.codec_type==='subtitle'&&TEXT_CODECS.includes(t.codec_name));
    if(!track)return;
    if(e.nativeIndex!==n){e.nativeIndex=n;clear(e)}
    const lang=String(track.tags?.language||'und');
    e.subtitle=Promise.resolve(translate?{lang:'ell',embedded:true,exact:true,translated:true,from:lang,cues:[],step:'manual'}:{lang,embedded:true,exact:true,cues:[],step:'manual'});
  }else if(kind==='online'){
    e.subtitle=(async()=>{
      const s=(await poolFor(e))[n];
      if(!s)return {cues:[]} as Plan;
      const cues=parse((await bounded(s.url)).bytes.toString('utf8'));
      return translate?{lang:'ell',cues:[],source:cues,exact:s.exact,translated:true,from:s.lang,label:s.label,step:'manual'}
        :{lang:s.lang,cues,exact:s.exact,label:s.label,step:'manual'};
    })();
  }
}
async function embeddedSubtitleCues(e:Entry){
  if(e.nativeIndex===undefined)return [];
  try{return await embeddedCues(e,e.nativeIndex)}catch{return []}
}
/**
 * Resolves a title server-side for a Home Assistant cast: picks the best playable
 * source, prepares the same subtitle plan as the browser/TV player and returns
 * both as a new stream ticket plus WebVTT-ready cues.
 */
/** Opens the first stream up to 1080p that responds. Casts use only these; the web player may also use larger ones. */
async function openCastSource(profileId:string,type:string,key:string){
  const candidates=await streamCandidates(type,key);
  if(!candidates.length)throw Error('No direct streams found for this title. Try again later.');
  const allowed=candidates.filter(x=>!x.aboveHd);
  if(!allowed.length)throw Error('Casting is limited to 1080p, and only larger streams were found for this title.');
  const tokens=addEntries(allowed,key,type,profileId,await sourcePort(),6,true);
  let chosen='';
  try{
    for(const t of tokens){
      const e=entries.get(t);
      if(!e)continue;
      try{await probe(e);chosen=t;return t}
      catch(error){
        logEvent('stream','warn','Cast source probe failed',{id:key,filename:e.filename,error:error instanceof Error?error.message:String(error)});
      }
    }
    logEvent('stream','error','No playable stream responded for cast',{id:key,profile:profileId});
    throw Error('No playable stream up to 1080p responded. Try again later.');
  }finally{
    for(const t of tokens)if(t!==chosen)closeEntry(t);
  }
}
/** Whether an open stream may be cast. Larger ones are for the web player only. */
export async function castableEntry(ticket:string){
  const e=entries.get(ticket);
  if(!e)return false;
  await probe(e);
  return !largeVideo(e.tracks);
}
export async function prepareCastStream(profileId:string,input:{id:string,type?:string;position:number;title?:string}){
  const raw=(input.id||'').trim();
  const match=/^tt\d{1,10}(?::(\d{1,4}):(\d{1,5}))?$/.exec(raw);
  if(!match)throw Error('Use an IMDb id like tt1219024, an episode id like tt1219024:1:2, or a nemesis://play/... link.');
  const type=match[1]?'series':'movie';
  const key=raw;
  if(!streamSource().length)throw Error('Add your AIOStreams link in the AtlasMedia add-on settings to cast streams.');
  const chosenTicket=await openCastSource(profileId,type,key);
  const chosen=entries.get(chosenTicket)!;
  let succeeded=false;
  try{
    const data=await(chosen.subtitle??=captions(chosen,bounded,await canTranslate(chosen)));
    let cues=data.cues;
    let lang=data.lang||'und';
    let timing:typeof cues|null=null;
    if(data.translated){
      const sourceCues=data.embedded?await embeddedSubtitleCues(chosen):(data.source||[]);
      if(sourceCues.length){
        const ai=translatorOf();
        try{
          if(!ai)throw Error('No translation provider configured');
          const lines=await ai.translate(profileId,sourceCues.map(c=>c.text),'Greek',AbortSignal.timeout(105000));
          cues=sourceCues.map((c,i)=>({...c,text:lines[i]??c.text}));lang='ell';
        }catch(error){
          logEvent('translation','warn','Cast subtitle translation failed; using original language',{
            id:key,profile:profileId,sourceLang:data.from||'und',cues:sourceCues.length,
            error:error instanceof Error?error.message:String(error),
          });
          cues=sourceCues;lang=data.from||'eng';
        }
      }else cues=sourceCues;
      if(!data.embedded&&!data.exact&&data.source?.length)timing=data.source;
    }else if(data.embedded&&!cues.length){
      cues=await embeddedSubtitleCues(chosen);
      lang=data.lang||lang;
    }else if(!data.embedded&&!data.exact&&cues.length){
      timing=cues;
    }
    if(timing&&timing.length&&cues.length){
      try{
        const alignment=await(chosen.alignment??=sync(chosen,timing));
        const shift=alignment?.shift||0;
        if(shift)cues=cues.map(c=>({...c,start:Math.max(0,c.start+shift),end:Math.max(0,c.end+shift)})).filter(c=>c.end>c.start+0.01);
      }catch(error){
        logEvent('sync','warn','Cast subtitle sync alignment failed; keeping original timing',{
          id:key,profile:profileId,cues:timing.length,
          error:error instanceof Error?error.message:String(error),
        });
      }
    }
    const cuts=chosen.duration?await markers(chosen.id,chosen.duration).catch(()=>[]):[];
    succeeded=true;
    return {ticket:chosenTicket,cues,lang,markers:cuts,...(input.title?{title:input.title}:{})};
  }finally{
    if(!succeeded)closeEntry(chosenTicket);
  }
}
export function registerStreams(app:App){
  void sourcePort().catch(()=>{});
  app.post('/api/web/play/:item',requireAuth(),async c=>{
    const {library,metadata}=c.get('services');
    const keyParam=c.req.param('item');
    const discovery=/^discover-(movie|series)-([1-9][0-9]{0,9})$/.exec(keyParam);
    const item=discovery
      ? {mediaType:discovery[1] as 'movie'|'series',tmdbId:discovery[2]!,externalIds:{} as Record<string,string>}
      : await library.getItem(c.get('auth').profileId,keyParam);
    const type=item.mediaType;
    const probe=c.req.query('availability')==='1';
    const {season,episode}=await c.req.json<{season:number,episode:number}>();
    if(type==='series'&&(!Number.isInteger(season)||!Number.isInteger(episode)||season<0||episode<1))
      return c.json({error:{message:'Choose an episode.'}},400);
    let id=[item.externalIds.imdb,item.externalIds.imdb_id,item.tmdbId].find(x=>/^tt\d+$/.test(x||''));
    if(!id)id=(await metadata.details(type,item.tmdbId).catch(()=>null))?.externalIds.imdb;
    if(!id||!/^tt\d+$/.test(id))return c.json({error:{message:'No IMDb match for this title.'}},404);
    const key=type==='series'?id+':'+season+':'+episode:id;
    const providers=streamSource();
    if(!providers.length)return c.json({error:{message:'Add your AIOStreams link in the AtlasMedia add-on settings to play in the browser.'}},503);
    if(probe){
      const available=async (target:string)=>{
        const checks=await Promise.all(providers.map(async manifest=>{
          try {
            const response=await fetch(manifest.replace(/\/manifest\.json$/,'')+'/stream/'+type+'/'+target+'.json',
              {signal:AbortSignal.timeout(10500),redirect:'error'});
            if(!response.ok)return null;
            const data=await response.json() as {streams?:Array<Record<string,unknown>>};
            if(!Array.isArray(data.streams))return null;
            return data.streams.some(s=>String(s.url).startsWith('https://') &&
              /⚡|🌩|\[(?:RD|AD|PM|TB|DL|ED|OC|PK|DB|EN)\+\]|\binstant\b/i.test([s.title,s.name,s.description].join(' ')));
          }catch{return null}
        }));
        return checks.includes(true)?true:checks.includes(false)?false:null;
      };
      let instant=await available(key);
      if(type==='series' && !instant){
        const details=await metadata.details(type,item.tmdbId).catch(()=>null);
        const latest=Math.max(1,...(details?.seasons||[]).filter(s=>s.airDate&&s.airDate<=new Date().toISOString().slice(0,10)).map(s=>s.seasonNumber));
        if(latest>1) instant=await available(id+':'+latest+':1');
      }
      return c.json({instant});
    }
    const candidates=await streamCandidates(type,key);
    const port=await sourcePort();
    // Ranking puts 1080p first. Two places are kept for larger streams, so "Next source" can still reach them.
    const large=candidates.filter(x=>x.aboveHd),hd=candidates.filter(x=>!x.aboveHd);
    const listed=new Set([...hd.slice(0,8-Math.min(2,large.length)),...large].slice(0,8));
    return c.json({sources:addEntries(candidates.filter(x=>listed.has(x)),key,type,c.get('auth').profileId,port,8)});
  });
  app.get('/api/web/media/:ticket/:file',async c=>{
    const ticket=c.req.param('ticket'),e=entries.get(ticket),file=c.req.param('file');
    if(!e||e.expires<Date.now())return c.notFound();
    c.header('Cache-Control','private, no-store');
    e.expires=Date.now()+900000;
    try{
      await probe(e);
      if(file==='index.m3u8')return c.body(playlist(e.duration!),200,{'Content-Type':'application/vnd.apple.mpegurl'});
      if(file==='markers')return c.json(await markers(e.id,e.duration!));
      if(file==='subtitles')return c.json(await options(e));
      if(file==='captions'||file==='sync'){
        const choice=c.req.query('choice');
        if(choice&&file==='captions')choose(e,choice,c.req.query('translate')==='1');
        const data=await(e.subtitle??=captions(e,bounded,await canTranslate(e)));
        if(file==='sync'){
          const timing=data.source??data.cues;
          return c.json(data.exact||!timing.length?{shift:0}:await(e.alignment??=sync(e,timing)));
        }
        const at=Number(c.req.query('at'))||0;
        let cues=data.cues;
        if(data.embedded&&e.folder){
          const path=join(e.folder,'embedded.srt'),offset=(e.first||0)*seconds;
          cues=existsSync(path)?parse(readFileSync(path,'utf8')).map(x=>({...x,start:x.start+offset,end:x.end+offset})):[];
        }
        const source=data.translated?(data.embedded?cues:data.source||[]):null;
        if(source){
          const out=translateLive(e,source,at);
          if(out.failed)return c.json({...data,source:undefined,lang:data.from,translated:false,cues:source,note:'Translation failed. Showing the original.'});
          return c.json({...data,source:undefined,cues:out.cues,pending:out.pending});
        }
        return c.json({...data,source:undefined,cues});
      }
      if(/^\d{1,5}\.ts$/.test(file))return c.body(new Uint8Array(await segment(e,parseInt(file))),200,{'Content-Type':'video/mp2t'});
      return c.notFound();
    }catch(error){
      logError(file==='sync'?'sync':'stream',file==='sync'?'Subtitle sync failed':'Stream request failed',error,{
        ticket,file,id:e.id,profile:e.profile,
      });
      return c.json({error:{message:'Source unavailable'}},502);
    }
  });
  // Gives the ticket to cast for an open stream: the same one, or a 1080p stream of the same title when it is larger.
  app.post('/api/web/cast-source/:ticket',requireAuth(),async c=>{
    const ticket=c.req.param('ticket'),e=entries.get(ticket),profileId=c.get('auth').profileId;
    if(!e||e.profile!==profileId||e.expires<Date.now())
      return c.json({error:{message:'This stream is no longer open. Start playback again and then cast.'}},410);
    try{return c.json({ticket:await castableEntry(ticket)?ticket:await openCastSource(profileId,e.type,e.id)})}
    catch(error){return c.json({error:{message:error instanceof Error&&error.message||'Source unavailable'}},502)}
  });
  app.post('/api/web/close/:ticket',requireAuth(),c=>{
    closeEntry(c.req.param('ticket'));
    return c.json({ok:true});
  });
}
