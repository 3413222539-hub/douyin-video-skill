// Browser fallback for on-demand analysis of a verified public player.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn,spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';

const runner=fileURLToPath(new URL('browser.py',import.meta.url));
const maxBytes=512*1024*1024;
const maxSpan=600;
export function interval(spec){
  if(!/^(?:\d+(?:\.\d+)?):(?:\d+(?:\.\d+)?)$/.test(spec)) return null;
  const [a,b]=spec.split(':').map(Number);
  if(!Number.isFinite(b)||a<0||b-a<.2||b-a>maxSpan)return null;
  return [a,b];
}

function inspect(file){
  const proc=spawnSync('ffprobe',['-v','error','-count_packets','-show_entries',
    'stream=index,codec_type,width,height,nb_read_packets:packet=stream_index,pts_time',
    '-of','compact=p=0',file],{windowsHide:true,timeout:25000,maxBuffer:12*1024*1024,encoding:'utf8'});
  if(proc.error?.code==='ENOENT')return {};
  if(proc.status!==0)return {error:'media_check_failed'};
  const lines=proc.stdout.split(/\r?\n/);
  const streams=lines.filter(x=>x.includes('codec_type='));
  const video=streams.find(x=>x.includes('codec_type=video'));
  if(!video || Number(video.match(/nb_read_packets=(\d+)/)?.[1]||0)<2)return {error:'no_video_frames'};
  const audio=streams.some(x=>x.includes('codec_type=audio')&&/nb_read_packets=[1-9]/.test(x));
  const idx=video.match(/index=(\d+)/)?.[1];
  const pts=lines.filter(s=>s.includes('stream_index='+idx+'|')).map(s=>Number(s.match(/pts_time=([\d.]+)/)?.[1])).filter(Number.isFinite);
  const span=pts.length?Math.max(0,pts.at(-1)-pts[0]):null;
  return {audioTrack:audio,recordedVideoSeconds:span===null?null:Number(span.toFixed(3))};
}

export async function readPlayer(id,{out='work/douyin-video',info=false,window=null}={}){
  if(!/^\d{10,24}$/.test(id))return {error:'invalid_id'};
  const args=['-I','-B','-X','utf8',runner,id,info?'info':'play',...(window||[]).map(String)];
  const dir=path.resolve(out), base=path.join(dir,id+'-'+randomUUID());
  const tmp=base+'.part',dest=base+'.webm';
  let child,created=false;
  try{
    if(!info)fs.mkdirSync(dir,{recursive:true});
    const exe=process.platform==='win32'?'python':'python3';
    const timeout=(info?135:(window?window[1]-window[0]:maxSpan)+200)*1000;
    child=spawn(exe,args,{stdio:['ignore','pipe','pipe'],shell:false,windowsHide:true,timeout});
    const done=new Promise(resolve=>{
      child.once('error',e=>resolve(e.code==='ENOENT'?'python_missing':'browser_start_failed'));
      child.once('close',(code,signal)=>resolve(signal?'browser_timeout':code!==0?'browser_start_failed':''));
    });
    let status='',bytes=0,head=Buffer.alloc(0);
    child.stderr.setEncoding('utf8');
    child.stderr.on('data',s=>{status=(status+s).slice(-16384)});
    const meter=new Transform({transform(chunk,enc,cb){
      bytes+=chunk.length;
      if(bytes>maxBytes)return cb(Error('media_too_large'));
      if(head.length<256)head=Buffer.concat([head,chunk.subarray(0,256-head.length)]);
      cb(null,chunk)
    }});
    if(info){
      child.stdout.resume();
    }else{
      const sink=fs.createWriteStream(tmp,{flags:'wx',mode:0o600});
      sink.on('open',()=>{created=true});
      await pipeline(child.stdout,meter,sink);
    }
    const exit=await done;
    if(exit)return {error:exit};
    const line=status.trim().split(/\r?\n/).findLast(s=>s.startsWith('TINGZHEN:'));
    if(!line)return {error:'invalid_browser_result'};
    const result=JSON.parse(line.slice(9));
    if(result.error||info)return result;
    if(bytes!==result.bytes || bytes<1024 || head.readUInt32BE(0)!==0x1a45dfa3 ||
       !head.includes(Buffer.from('webm')))return {error:'invalid_capture'};
    const verified=inspect(tmp);
    if(verified.error)return verified;
    const expected=result.endSeconds-result.startSeconds;
    const delta=(verified.recordedVideoSeconds??expected)-expected;
    if(Math.abs(delta)>Math.max(.65,expected*.025))return {error:'incomplete_playback'};
    fs.renameSync(tmp,dest);
    return {...result,...verified,path:dest};
  }catch(e){
    if(child&&child.exitCode===null)child.kill();
    return {error:e.message==='media_too_large'?e.message:'browser_io_error'};
  }finally{
    if(created)fs.rmSync(tmp,{force:true});
  }
}
