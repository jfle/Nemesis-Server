import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const run=promisify(execFile);
const ffmpeg=process.env.FFMPEG||'ffmpeg';
async function json(url:string){
  try{
    const res=await fetch(url,{signal:AbortSignal.timeout(7000)});
    return res.ok?await res.json() as any:null;
  }catch{return null}
}
export async function markers(id:string,duration:number){
  const [imdb,s,e]=id.split(':');
  if(!e)return [];
  const query='?imdb_id='+imdb+'&season='+s+'&episode='+e;
  const [a,b]=await Promise.all([json('https://api.theintrodb.org/v3/media'+query+'&duration_ms='+Math.round(duration*1000)),
    json('https://api.introdb.app/segments'+query)]);
  const result:{kind:string,start:number,end:number}[]=[];
  for(const kind of ['recap','intro']){
    for(const entry of [...(Array.isArray(a?.[kind])?a[kind]:[]),b?.[kind]]){
      const start=Number(entry?.start_ms??0)/1000,end=Number(entry?.end_ms)/1000;
      if(start>=0&&end-start>=5&&end-start<=240&&end<duration&&start<duration/2&&
        !result.some(r=>Math.min(end,r.end)-Math.max(start,r.start)>0.5*(end-start))){
        result.push({kind,start,end});break;
      }
    }
  }
  return result.sort((x,y)=>x.start-y.start);
}
type Download=(url:string,range?:string,limit?:number)=>Promise<{bytes:Buffer,size:number}>;
async function fileHash(url:string,download:Download){
  const {bytes:first,size}=await download(url,'bytes=0-65535',65536);
  if(!Number.isSafeInteger(size)||size<131072)throw Error();
  const last=(await download(url,'bytes='+(size-65536)+'-'+(size-1),65536)).bytes;
  let hash=BigInt(size);
  for(const buf of [first,last]){
    if(buf.length!==65536)throw Error();
    for(let i=0;i<65536;i+=8)hash+=buf.readBigUInt64LE(i);
  }
  return 'videoHash='+BigInt.asUintN(64,hash).toString(16).padStart(16,'0')+'&videoSize='+size;
}
function language(code:string){
  const base=String(code||'und').trim().toLowerCase().split(/[-_]/)[0]||'und';
  return ({gre:'ell',el:'ell',greek:'ell',en:'eng',ger:'deu',de:'deu',fre:'fra',fr:'fra'} as Record<string,string>)[base]||base;
}
export function parse(text:string){
  const blocks=text.replace(/\r/g,'').split(/\n\s*\n/);
  const cues=[];
  for(const b of blocks){
    const m=b.match(/(\d+):(\d\d):(\d\d)[,.](\d{3})\s+-->\s+(\d+):(\d\d):(\d\d)[,.](\d{3}).*\n([\s\S]+)/);
    if(!m)continue;
    const time=(i:number)=>Number(m[i])*3600+Number(m[i+1])*60+Number(m[i+2])+Number(m[i+3])/1000;
    const start=time(1),end=time(5);
    if(end>start)cues.push({start,end,text:m[9].trim().replace(/<[^>]*>/g,'')});
  }
  return cues;
}
type Cues=ReturnType<typeof parse>;
// Only shift when two independent portions agree on a clear dialogue alignment.
export function align(cues:Cues,reference:Cues){
  if(reference.length<32||cues.length<32)return 0;
  const step=0.1,limit=Math.min(10800,reference.at(-1)!.end);
  const speech=new Uint8Array(Math.ceil(limit/step)+1);
  for(const x of reference)speech.fill(1,Math.round(x.start/step),Math.round(x.end/step));
  const visible=cues.filter(c=>c.start>22&&c.end<limit-22);
  const picks:number[]=[];
  for(const fraction of [0,1,2]){
    const slice=visible.slice(Math.floor(visible.length*fraction/3),Math.floor(visible.length*(fraction+1)/3));
    const points=slice.filter(c=>c.start>22&&c.end<limit-22).map(c=>Math.round(c.start/step));
    if(points.length<10)continue;
    const scores=[];
    for(let n=-200;n<=200;n++){
      let total=0;
      for(const p of points)total+=speech[p+n+3]+speech[p+n+1]-speech[p+n-2]-speech[p+n-4];
      scores.push({lag:n,score:total/points.length});
    }
    scores.sort((a,b)=>b.score-a.score);
    const best=scores[0];
    if(best.score>0.38&&best.score-scores.find(x=>Math.abs(x.lag-best.lag)>18)!.score>0.14)picks.push(best.lag);
  }
  const hit=picks.find(x=>picks.filter(y=>Math.abs(x-y)<=4).length>=2);
  return hit&&Math.abs(hit)>3?hit/10:0;
}
type Media={type:string,id:string,url:string,filename:string,local:string,tracks?:any[],duration?:number};
async function embedded(e:Media,index:number){
  const {stdout}=await run(ffmpeg,['-nostdin','-v','error','-protocol_whitelist','tcp,http','-i',e.local,
    '-map','0:'+index,'-t','480','-f','srt','pipe:1'],{timeout:22000,maxBuffer:1500000});
  return parse(stdout);
}
/** Extracts a whole embedded subtitle stream (used when casting to a device that needs a VTT file). */
export async function embeddedCues(e:Media,index:number){
  const {stdout}=await run(ffmpeg,['-nostdin','-v','error','-protocol_whitelist','tcp,http','-i',e.local,
    '-map','0:'+index,'-f','srt','pipe:1'],{timeout:90000,maxBuffer:8*1024*1024});
  return parse(stdout);
}
async function audio(e:Media){
  const {stderr}=await run(ffmpeg,['-nostdin','-hide_banner','-protocol_whitelist','tcp,http','-i',e.local,
    '-t','300','-vn','-sn','-af','silencedetect=n=-32dB:d=0.25','-f','null','-'],{timeout:22000,maxBuffer:1500000});
  const result:Cues=[];let start=0;
  for(const match of stderr.matchAll(/silence_(start|end): ([\d.]+)/g)){
    if(match[1]==='end')start=Number(match[2]);
    else result.push({start,end:Number(match[2]),text:''});
  }
  return result;
}
export type Source={url:string,lang:string,exact:boolean,score:number,label:string};
export type Plan={lang?:string,cues:Cues,shift?:number,exact?:boolean,embedded?:boolean,translated?:boolean,
  from?:string,source?:Cues,label?:string,step?:string};
/** Lower-case words of a release name that say which file a subtitle was made for. */
function words(name:string){return name.toLowerCase().split(/[^a-z0-9]+/).filter(x=>x.length>2&&!/^(mkv|mp4|avi|www|com)$/.test(x))}
/** Made for this exact file: the OpenSubtitles hash matched, or the release name agrees on most of its words. */
export function exactFor(filename:string,s:{hash:boolean,label:string}){
  if(s.hash)return true;
  const names=words(filename);
  if(names.length<3)return false;
  const label=s.label.toLowerCase();
  return names.filter(x=>label.includes(x)).length>=Math.max(3,Math.ceil(names.length*0.7));
}
/** OpenSubtitles results for this stream, best match first (file hash, then release words). */
export async function sources(e:Media,download:Download):Promise<Source[]>{
  const base='https://opensubtitles-v3.strem.io/subtitles/'+e.type+'/'+e.id;
  const hash=await fileHash(e.url,download).catch(()=>'');
  const extra=[hash,e.filename?'filename='+encodeURIComponent(e.filename):''].filter(Boolean).join('&');
  const [matched,catalog]=await Promise.all([extra?json(base+'/'+extra+'.json'):null,json(base+'.json')]);
  const names=words(e.filename||'');
  const seen=new Set<string>();
  return [...(matched?.subtitles||[]),...(catalog?.subtitles||[])].filter((s:any)=>s?.url&&!seen.has(s.url)&&seen.add(s.url)).map((s:any)=>{
    const label=[s.subtitleFileName,s.movieReleaseName,s.releaseGroup].filter(Boolean).join(' ');
    const isHash=!!hash&&s.m==='h';
    return {url:String(s.url),lang:language(String(s.lang||'')),label,exact:exactFor(e.filename||'',{hash:isHash,label}),
      score:(isHash?500:0)+names.filter(x=>label.toLowerCase().includes(x)).length};
  }).sort((a,b)=>Number(b.exact)-Number(a.exact)||b.score-a.score);
}
export const TEXT_CODECS=['subrip','ass','webvtt','mov_text'];
/** Prefer full Greek dialogue, then known source languages, then unlabelled text. */
export function preferredSubtitleIndex(tracks:any[]):number|undefined{
  const rank=(track:any)=>{
    const lang=language(track.tags?.language);
    const i=['ell','eng','deu','fra'].indexOf(lang);
    return i>=0?i:lang==='und'?5:4;
  };
  return tracks.filter(t=>t.codec_type==='subtitle'&&TEXT_CODECS.includes(t.codec_name)&&
    !t.disposition?.forced&&!/\b(forced|signs?|songs?|commentary)\b/i.test(t.tags?.title||''))
    .sort((a,b)=>rank(a)-rank(b))[0]?.index;
}
export const LANGUAGE_NAMES:Record<string,string>={ell:'Greek',eng:'English',deu:'German',fra:'French',spa:'Spanish',ita:'Italian',por:'Portuguese',nld:'Dutch',rus:'Russian',tur:'Turkish'};
/**
 * Automatic stream subtitle order, matching AtlasMedia Player:
 * 1. Greek built into the video;
 * 2. Greek made for this exact file;
 * 3. other available Greek subtitles;
 * 4. the best online subtitle in another language, translated into Greek (English first);
 * 5. translation of the video's own built-in subtitles (only after online files and their translations fail);
 * 6. untranslated English, then other built-in subtitles as the last resort.
 * [canTranslate]: a server translation provider is configured. The translation itself runs in streams.ts.
 */
export async function captions(e:Media,download:Download,canTranslate=false,target='ell'):Promise<Plan>{
  const pool=await sources(e,download).catch(()=>[] as Source[]);
  const internal=e.tracks?.filter(t=>t.codec_type==='subtitle'&&TEXT_CODECS.includes(t.codec_name))||[];
  const nativeIndex=(e as Media & {nativeIndex?:number}).nativeIndex;
  const native=internal.find(t=>t.index===nativeIndex);
  const nativeLang=native?language(native.tags?.language||'und'):undefined;
  const fetchCues=async(s:Source)=>{try{const cues=parse((await download(s.url)).bytes.toString('utf8'));return cues.length>=5?cues:null}catch{return null}};
  if(native&&nativeLang===target)return {lang:target,embedded:true,exact:true,cues:[],step:'embedded'};
  // sources() orders exact matches first. Skip broken files before considering translation.
  for(const s of pool.filter(x=>x.lang===target)){
    const cues=await fetchCues(s);
    if(cues)return {lang:target,cues,shift:0,exact:s.exact,label:s.label,step:s.exact?'exact':'online'};
  }
  if(canTranslate){
    // Like the player: human subtitles found online and their translations come before translating the
    // video's own text. English is the default source language; other languages follow by match score.
    const rank=(l:string)=>l==='eng'?0:1;
    const candidates=pool.filter(x=>x.lang!==target&&x.lang&&x.lang!=='und')
      .sort((a,b)=>Number(b.exact)-Number(a.exact)||rank(a.lang)-rank(b.lang)||b.score-a.score);
    for(const s of candidates){
      const cues=await fetchCues(s);
      if(cues)return {lang:target,cues:[],source:cues,exact:s.exact,translated:true,from:s.lang,label:s.label,step:'translate-online'};
    }
  }
  if(native&&canTranslate)return {lang:target,embedded:true,exact:true,translated:true,from:nativeLang,cues:[],step:'translate-embedded'};
  if(native&&nativeLang==='eng')return {lang:'eng',embedded:true,exact:true,cues:[],step:'fallback'};
  for(const s of pool.filter(x=>x.lang==='eng').slice(0,3)){
    const cues=await fetchCues(s);if(cues)return {lang:'eng',cues,shift:0,exact:s.exact,label:s.label,step:'fallback'};
  }
  if(native)return {lang:nativeLang,embedded:true,exact:true,cues:[],step:'fallback'};
  return {cues:[]};
}
export async function sync(e:Media,cues:Cues){
  if(cues.length<32)return {shift:0,checked:false};
  const duration=e.duration||480;
  const ref=e.tracks?.find(t=>t.codec_type==='subtitle'&&['subrip','ass','webvtt','mov_text'].includes(t.codec_name)&&language(t.tags?.language)==='eng');
  const reference=await (ref?embedded(e,ref.index):audio(e)).catch(()=>[]);
  return {shift:align(cues.filter(t=>t.start<duration),reference),checked:reference.length>=32};
}
