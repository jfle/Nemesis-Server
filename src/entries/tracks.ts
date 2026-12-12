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
  return ({gre:'ell',el:'ell',en:'eng',ger:'deu',de:'deu',fre:'fra',fr:'fra'} as Record<string,string>)[code]||code;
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
export async function captions(e:Media,download:Download){
  const base='https://opensubtitles-v3.strem.io/subtitles/'+e.type+'/'+e.id;
  const hash=await fileHash(e.url,download).catch(()=>'');
  const extra=[hash,e.filename?'filename='+encodeURIComponent(e.filename):''].filter(Boolean).join('&');
  const [matched,catalog]=await Promise.all([extra?json(base+'/'+extra+'.json'):null,json(base+'.json')]);
  const names=e.filename.toLowerCase().split(/[^a-z0-9]+/).filter(x=>x.length>2);
  const pool=[...(matched?.subtitles||[]),...(catalog?.subtitles||[])].map((s:any)=>{
    const label=[s.subtitleFileName,s.movieReleaseName,s.releaseGroup].join(' ').toLowerCase();
    return {url:s.url,lang:language(s.lang),exact:!!hash&&s.m==='h',score:(hash&&s.m==='h'?500:0)+names.filter(x=>label.includes(x)).length};
  }).sort((a,b)=>b.score-a.score);
  const internal=e.tracks?.filter(t=>t.codec_type==='subtitle'&&['subrip','ass','webvtt','mov_text'].includes(t.codec_name))||[];
  const seen=new Set<string>();
  for(const lang of ['ell','eng','deu','fra']){
    const native=internal.find(t=>language(t.tags?.language)===lang);
    if(native&&native.index===(e as Media & {nativeIndex?:number}).nativeIndex)return {lang,embedded:true,exact:true,cues:[]};
    let tries=0;
    for(const s of pool){
      if(s.lang!==lang||seen.has(s.url)||!s.url)continue;
      if(++tries>3)break;
      seen.add(s.url);
      try{
        const {bytes}=await download(s.url);
        const cues=parse(bytes.toString('utf8'));
        if(!cues.length)continue;
        return {lang,cues,shift:0,exact:s.exact};
      }catch{continue}
    }
  }
  return {cues:[]};
}
export async function sync(e:Media,cues:Cues){
  const duration=e.duration||480;
  const ref=e.tracks?.find(t=>t.codec_type==='subtitle'&&['subrip','ass','webvtt','mov_text'].includes(t.codec_name)&&language(t.tags?.language)==='eng');
  const reference=await (ref?embedded(e,ref.index):audio(e)).catch(()=>[]);
  return {shift:align(cues.filter(t=>t.start<duration),reference),checked:reference.length>=32};
}
