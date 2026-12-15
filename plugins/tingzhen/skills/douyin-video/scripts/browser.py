"""Read only the chosen public player's output. Stdout carries WebM, stderr the final status."""
import base64
import json
import math
import re
import sys
import time
from urllib.parse import urlsplit

WINDOW = 600
DATA_CAP = 512 * 1024 * 1024
PREFIX = "TINGZHEN:"
class Stop(Exception):
    pass

def identity(url, work_id):
    page = urlsplit(url)
    return (page.scheme == "https" and page.netloc in
            {"www.douyin.com", "jingxuan.douyin.com", "douyin.com", "m.douyin.com"}
            and page.path.rstrip("/") in ("/video/"+work_id, "/m/video/"+work_id))

def text(value, n=220):
    return " ".join((value or "").split())[:n]

def launch(pw):
    for channel in ("msedge", "chrome", None):
        try:
            return pw.chromium.launch(channel=channel, headless=True, timeout=13000)
        except Exception:
            continue
    raise Stop("browser_missing")

# Only the video element inside the matching work's detail player can be selected.
FIND = r"""id => {
 const detail=document.querySelector('[data-e2e="video-detail"]');
 const gate=/安全验证|验证码中间页|访问验证|验证中心|请完成验证/.test(document.title)
    || (!detail && /请完成下列验证|拖动滑块完成|请先登录后观看|登录后才可观看/.test(document.body?.innerText?.slice(0,800)||''));
 if(gate) return {reason:'verification_or_login'};
 if (!detail) return null;
 const main=detail.querySelector('[data-e2e="player-container"].video_'+id);
 if(!main)return null;
 const rect=v=>v.getBoundingClientRect();
 const visible=v=> v.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})
       && rect(v).width>=180 && rect(v).height>=120 && rect(v).bottom>0
       && rect(v).right>0 && rect(v).top<innerHeight && rect(v).left<innerWidth;
 const vs=[...main.querySelectorAll('video')].filter(v=>visible(v) && v.readyState>=2 &&
     v.videoWidth>0 && v.videoHeight>0 && Number.isFinite(v.duration) && v.duration>0);
 if(vs.length!==1)return null;
 const v=vs[0];
 if(v.mediaKeys || v.controlsList?.contains('nodownload') ||
    /登录后才可观看|付费后观看|仅限好友观看|该作品已设为私密|登录后继续观看|当前视频暂不支持下载/.test(main.innerText))
   return {reason:'access_or_download_restricted'};
 const user=detail.querySelector('[data-e2e="user-info"]');
 const name=[...user?.querySelectorAll('a[href*="/user/"]')||[]].map(e=>e.innerText.trim()).find(Boolean);
 const date=detail.querySelector('[data-e2e="detail-video-publish-time"]')?.innerText?.replace(/^发布时间[：:]\s*/, '');
 const label=detail.querySelector('[data-e2e="detail-video-info"] h1')?.innerText ||
   document.title.replace(/\s*-\s*抖音(?:精选)?\s*$/,'');
 return {title:label,author:name,published:date,seconds:v.duration,width:v.videoWidth,height:v.videoHeight};
}"""

def find_player(page, work_id, timeout=55):
    deadline = time.monotonic() + timeout
    while time.monotonic()<deadline:
        page.wait_for_timeout(300)
        try:
            state=page.evaluate(FIND, work_id)
        except Exception:
            if page.is_closed():
                raise Stop("browser_closed")
            continue
        if state and state.get("reason"):
            raise Stop(state["reason"])
        if not state:
            continue
        if not identity(page.url, work_id):
            raise Stop("wrong_work")
        # The player and the text sidebar can finish loading at different times.
        if not state.get("title") or not state.get("author"):
            page.wait_for_timeout(500)
            state=page.evaluate(FIND,work_id)
            if not state or state.get('reason'):
                continue
        selector='[data-e2e="video-detail"] [data-e2e="player-container"].video_'+work_id+' video'
        candidates=[v for v in page.query_selector_all(selector) if v.is_visible()
                    and v.evaluate("(v)=>v.readyState>=2 && v.videoWidth>0 && v.getBoundingClientRect().width>=180")]
        if len(candidates)!=1:
            continue
        meta={k:state[k] for k in ("width","height","seconds")}
        for k in ("title","author","published"):
            value=text(state.get(k))
            if value:
                meta[k]=value
        return candidates[0],meta
    raise Stop("player_not_available")

BEGIN = r"""async (v,{start,end,id}) => {
 if(!v.captureStream || !window.MediaRecorder || v.mediaKeys) return {error:'playback_unsupported'};
 if(!v.closest('.video_'+id) || !v.isConnected) return {error:'wrong_work'};
 const initial=v.currentSrc, duration=v.duration;
 v.pause(); v.loop=false; v.playbackRate=1;
 if(Math.abs(v.currentTime-start)>.002)v.currentTime=start;
 const until=performance.now()+12000;
 while(v.seeking||v.readyState<2){
   if(performance.now()>until)return {error:'seek_failed'};
   await new Promise(ok=>setTimeout(ok,70));
 }
 if(Math.abs(v.currentTime-start)>.18)return {error:'seek_failed'};
 const stream=v.captureStream();
 const tracks=stream.getVideoTracks();
 if(!tracks.length||tracks[0].muted||tracks[0].readyState!=='live')return {error:'video_unavailable'};
 const typ=stream.getAudioTracks().length?'video/webm;codecs=vp8,opus':'video/webm;codecs=vp8';
 if(!MediaRecorder.isTypeSupported(typ))return {error:'encoder_unavailable'};
 const rec=new MediaRecorder(stream,{mimeType:typ,videoBitsPerSecond:2400000});
 const s={queue:[],error:'',done:false,stopping:false,last:v.currentTime,bytes:0,audio:false};
 const finish=err=>{
   if(s.stopping)return;
   s.stopping=true;
   s.error=err;
   clearInterval(timer);
   if(rec.state!=='inactive')rec.stop();
   v.pause()
 };
 const check=()=>{
   if(s.stopping)return;
   if(!v.isConnected || v.currentSrc!==initial || !v.closest('.video_'+id)
         || v.mediaKeys || Math.abs(v.duration-duration)>.2 || v.currentTime<s.last-.15)
      return finish('player_changed');
   if(v.error || rec.state==='inactive')return finish('playback_interrupted');
   if(stream.getAudioTracks().some(t=>t.readyState==='live'&&!t.muted))s.audio=true;
   s.last=v.currentTime;
   if(s.last>=end-.01 || v.ended) finish(s.last<end-.25?'incomplete_playback':'')
 };
 const timer=setInterval(check,45);
 v.addEventListener('ended',check,{once:true});
 rec.ondataavailable=e=>{if(e.data.size){s.bytes+=e.data.size;s.queue.push(e.data)}};
 rec.onstop=()=>{s.done=true;clearInterval(timer)};
 rec.onerror=()=>finish('encoder_error');
 rec.start(800);
 try{await Promise.race([v.play(),new Promise((_,bad)=>setTimeout(bad,9000))])}
 catch{finish('playback_unavailable');return {error:'playback_unavailable'}}
 return {read:async ()=>{
   const chunks=s.queue.splice(0,4),contents=[];
   for(const block of chunks){
     const bytes=new Uint8Array(await block.arrayBuffer());
     for(let i=0;i<bytes.length;i+=196608){
       const cut=bytes.subarray(i,i+196608);
       let raw='';
       for(let j=0;j<cut.length;j+=8192)raw+=String.fromCharCode(...cut.subarray(j,j+8192));
       contents.push(btoa(raw))
     }
   }
   return {contents,done:s.done&&!s.queue.length,error:s.error,seconds:s.last,audio:s.audio,bytes:s.bytes};
 }};
}"""

def wait_for_view(page, element, work_id):
    deadline=time.monotonic()+15
    since=None
    dismissed=False
    while time.monotonic()<deadline:
        page.wait_for_timeout(230)
        if not identity(page.url,work_id):
            raise Stop('wrong_work')
        if '验证' in page.title()[:8]:
            raise Stop('verification_or_login')
        visible=element.evaluate("""v=>{
            const r=v.getBoundingClientRect(),node=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
            return !!node && node.closest('[data-e2e="player-container"]')===v.closest('[data-e2e="player-container"]')
        }""")
        if visible:
            if since is None: since=time.monotonic()
            if time.monotonic()-since>1.6:return
            continue
        since=None
        if dismissed:continue
        # The close icon lives in the title row's top right corner.
        promo=page.get_by_text('登录后免费畅享高清视频',exact=True)
        for header in promo.all():
            if not header.is_visible():continue
            row=header.locator('xpath=ancestor-or-self::div[.//*[local-name()="svg"]][1]')
            if row.count()!=1 or row.text_content().strip()!='登录后免费畅享高清视频':continue
            close=row.locator('svg')
            if close.count()!=1 or not close.is_visible():continue
            a=row.bounding_box()
            c=close.bounding_box()
            if a and c and 6<c['width']<64 and c['x']>a['x']+a['width']*.75:
                close.click(timeout=2600)
                dismissed=True
                break
    raise Stop("player_obscured")

def play(page, element, work_id, meta, window, sink):
    length=meta['seconds']
    start,end=(window or (0,length))
    end=min(end,length)
    if start>=end or start<0 or end-start<0.2:
        raise Stop('invalid_window')
    if end-start>WINDOW:
        raise Stop('window_required')
    if not identity(page.url,work_id):
        raise Stop('wrong_work')
    # The optional HD prompt can arrive after the player. Allow its open/close
    # transition to finish. Do not interact with any account or verification form.
    wait_for_view(page,element,work_id)
    tracker=element.evaluate_handle(BEGIN,dict(start=start,end=end,id=work_id))
    error=tracker.evaluate("obj=>obj.error")
    if error:
        raise Stop(error)
    started=last_advance=time.monotonic()
    last=start
    total=0
    while True:
        page.wait_for_timeout(320)
        if not identity(page.url,work_id):
            raise Stop("player_changed")
        block=tracker.evaluate("obj=>obj.read()")
        if block['error']:
            raise Stop(block['error'])
        if block["bytes"]>DATA_CAP:
            raise Stop("media_too_large")
        now=time.monotonic()
        if block["seconds"]>last+.025:
            last_advance=now
            last=block["seconds"]
        if now-last_advance>14 or now-started>end-start+35:
            raise Stop("playback_interrupted")
        for part in block["contents"]:
            data=base64.b64decode(part,validate=True)
            total+=len(data)
            if total>DATA_CAP:
                raise Stop("media_too_large")
            sink.write(data)
        if block["done"]:
            if block["seconds"]<end-.22 or total!=block["bytes"] or total<1024:
                raise Stop("incomplete_playback")
            sink.flush()
            return {"startSeconds":start,"endSeconds":round(block['seconds'],3),
                    "audioTrack":bool(block['audio']),"bytes":total}

def run(work_id,info,window,sink):
    if not re.fullmatch('[0-9]{10,24}',work_id):
        return {"error":"invalid_id"}
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        return {"error":"playwright_missing"}
    meta={}
    try:
        with sync_playwright() as pw:
            browser=launch(pw)
            try:
                page=browser.new_page(viewport={"width":1480,"height":940},locale='zh-CN',accept_downloads=False)
                page.set_default_timeout(12000)
                page.on("popup",lambda pop:pop.close())
                page.goto("https://jingxuan.douyin.com/m/video/"+work_id,wait_until="commit",timeout=23000)
                element,meta=find_player(page,work_id)
                if not info:
                    meta.update(play(page,element,work_id,meta,window,sink))
                return meta
            finally:
                browser.close()
    except Stop as err:
        return {**meta,"error":str(err)}
    except Exception:
        return {**meta,"error":"browser_read_failed"}

if __name__=="__main__":
    try:
        _,work_id,mode,*opts=sys.argv
        window=[float(x) for x in opts] or None
        if window and (len(window)!=2 or not all(math.isfinite(x) for x in window)):
            raise ValueError()
        result=run(work_id,mode=="info",window,sys.stdout.buffer)
    except Exception:
        result={"error":"invalid_request"}
    print(PREFIX+json.dumps(result,ensure_ascii=True),file=sys.stderr,flush=True)
