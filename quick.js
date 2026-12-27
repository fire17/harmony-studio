import {SR} from './audio.js';

// Reuse an in-flight preview when the user picks the same result. Keep PCM in
// one-second pages. Schedule only the next fraction of a second for listening.
const second=SR*4;
export async function tytFailure(response){
 if(response.status===403 && response.headers.get('Content-Type')?.includes('application/json')){
  const body=await response.json().catch(()=>null);
  if(body?.code==='SIGN_IN_REQUIRED')return 'signin';
 }
 return response.status===503?'tools':response.status===429?'busy':'source';
}
export class QuickAudio {
 constructor(id,request,change,maxSeconds=2400){
  this.id=id;this.change=change;this.pages=[];this.bytes=0;this.sent=0;
  this.controller=new AbortController();
  this.ready=this.receive(request,maxSeconds).catch(e=>{
   if(!this.closed){this.error=e.message;this.close();change('error',e.message);}
   return false;
  });
 }
 async receive(request,maxSeconds){
  const res=await request(this.id,this.controller.signal);
  if(!res.ok)throw Error(await tytFailure(res));
  const reader=res.body.getReader();
  for(;;){
   const {value,done}=await reader.read();if(done)break;
   if(this.closed)return false;
   if(this.bytes+value.length>second*maxSeconds+1)throw Error('length');
   for(let offset=0;offset<value.length;){
    const start=this.bytes%second;
    if(!start)this.pages.push(new Uint8Array(second));
    const n=Math.min(second-start,value.length-offset);
    this.pages.at(-1).set(value.subarray(offset,offset+n),start);
    this.bytes+=n;offset+=n;
   }
   this.pump();
   if(this.opening)this.ondata?.();
  }
  // Plain stereo PCM plus a single success byte. Never save partial results.
  if(this.bytes<5||this.bytes%4!==1)throw Error('incomplete');
  const marker=this.pages.at(-1)[(this.bytes-1)%second];
  if(marker!==1)throw Error(marker===2?'signin':'incomplete');
  this.bytes--;
  if(this.bytes%second===0)this.pages.pop();
  this.complete=true;this.pump();return true;
 }
 get seconds(){return Math.floor(this.bytes/4)/SR;}
 get position(){return Math.max(0,Math.min(this.seconds,this.sent/SR-Math.max(0,(this.until||0)-(this.ctx?.currentTime||0))));}
 toggle(){
  if(this.closed)return;
  if(this.playing){
   this.playing=false;clearInterval(this.timer);this.ctx.suspend().catch(()=>{});this.change('idle');return;
  }
  this.ctx??=new AudioContext({sampleRate:SR});
  this.playing=true;
  this.ctx.resume().catch(()=>{if(!this.closed){this.close();this.change('error','play');}});
  this.change('loading');this.timer=setInterval(()=>{this.pump();if(this.opening)this.ondata?.();},32);this.pump();
 }
 pump(){
  if(!this.playing||this.closed)return;
  const ctx=this.ctx,now=ctx.currentTime;
  let left=Math.floor(this.bytes/4)-this.sent;
  if(!left&&this.complete&&now>=this.until){
   this.playing=false;clearInterval(this.timer);this.sent=this.until=0;this.change('idle');return;
  }
  while(left>0&&(!this.until||this.until<now+.45)){
   const start=this.sent%SR;
   if(!this.complete&&left<Math.min(SR-start,1024))break;
   const count=Math.min(SR-start,left,11025);
   const samples=new Int16Array(this.pages[Math.floor(this.sent/SR)].buffer,start*4,count*2);
   const buf=ctx.createBuffer(2,count,SR);
   for(let channel=0;channel<2;channel++){
    const out=buf.getChannelData(channel);
    for(let j=0;j<count;j++)out[j]=samples[j*2+channel]/32768;
   }
   const source=ctx.createBufferSource();source.buffer=buf;source.connect(ctx.destination);
   const at=Math.max(now+.012,this.until||0);source.start(at);
   this.until=at+count/SR;this.sent+=count;left-=count;
   if(!this.opening)this.change('playing');
  }
 }
 // FFmpeg has already decoded the audio. Fill stereo buffers directly.
 samples(n=Math.floor(this.bytes/4)){
  const channels=[new Float32Array(n),new Float32Array(n)];
  for(let start=0;start<n;start+=SR){
   const frames=Math.min(SR,n-start),x=new Int16Array(this.pages[start/SR].buffer,0,frames*2);
   for(let i=0;i<frames;i++){
    channels[0][start+i]=x[2*i]/32768;channels[1][start+i]=x[2*i+1]/32768;
   }
  }
  return channels;
 }
 close(){
  if(this.closed)return;
  this.closed=true;this.opening=false;this.controller.abort();this.playing=false;clearInterval(this.timer);
  this.ctx?.close().catch(()=>{});this.pages=[];this.change('idle');
 }
}
