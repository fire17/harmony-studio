import {SR,B,partsOf,floatPCM,makeBuffer,unpack,pcm,wavHeader} from './audio.js';
import {block} from './library.js';
export class Mixer {
 constructor(notify){
  this.notify=notify;this.nodes=new Set();this.speed=1;this.at=0;this.buffers=new Map();this.seq=0;
  this.drafts=new Map();this.level=[1,1,1,1,1,1];this.mute=new Set();this.solo=-1;
 }
 async unlock(){
  if(!this.ctx){
   const ctx=this.ctx=new AudioContext({sampleRate:SR});
   this.gains=Array.from({length:7},()=>{const g=ctx.createGain();g.connect(ctx.destination);return g;});
   this.apply();
  }
  if(this.ctx.state!=='running')await this.ctx.resume();
 }
 volume(i){return this.solo>=0?(i===this.solo?this.level[i]:0):this.mute.has(i)?0:this.level[i];}
 apply(){this.gains?.forEach((g,i)=>g.gain.setTargetAtTime(i===6?1:this.volume(i),this.ctx.currentTime,.008));}
 reset(){this.level=[1,1,1,1,1,1];this.mute.clear();this.solo=-1;this.apply();}
 get time(){return this.playing?Math.max(0,this.at+(this.ctx.currentTime-this.base)*this.speed):this.at;}
 get max(){return (this.source?this.track.frames:Math.min(this.track?.frames||0,this.ready*B))/SR;}
 load(track,source=null){
  this.stop();this.at=0;this.track=track;this.ready=source||!track?0:Math.ceil(track.frames/B);
  this.buffers.clear();this.drafts.clear();this.preview=null;this.early=new Map();this.bandReady=0;this.source=source;this.speed=1;this.reset();this.loop=null;
 }
 addBand(k,band){
  const early=this.early.get(k);
  if(k!==this.bandReady||!Array.isArray(early))throw Error('Unexpected instrument block');
  this.drafts.delete(k);this.early.set(k,{voice:early[0],...band});
  this.bandReady++;
 }
 previewAt(k){
  const early=this.early.get(k),draft=this.drafts.get(k);
  const band=draft&&Array.isArray(early)?{...draft,voice:early[0]}:early||draft;
  if(Array.isArray(band)){
   // Only retain vocals. The backing is an exact residual, rebuilt for
   // scheduled playback blocks instead of retaining a second full track.
   const voice=band[0],n=voice.length;
   const backing=new AudioBuffer({length:n,sampleRate:SR,numberOfChannels:2});
   for(let c=0;c<2;c++){
    const b=backing.getChannelData(c),v=voice.getChannelData(c);
    const x=this.source.getChannelData(c%this.source.numberOfChannels);
    for(let i=0;i<n;i++)b[i]=x[k*B+i]-v[i];
   }
   return [voice,backing];
  }
  // Only expand the currently scheduled section. Store the instrument preview
  // in RAM and derive the remaining sound directly from the original samples.
  const {voice,pcm,n,gains}=band;
  const buffers=[voice,...Array.from({length:5},()=>new AudioBuffer({sampleRate:SR,numberOfChannels:2,length:n}))];
  for(let c=0;c<2;c++){
   const other=buffers[5].getChannelData(c),v=voice.getChannelData(c);
   const src=this.source.getChannelData(c%this.source.numberOfChannels);
   for(let j=0;j<n;j++)other[j]=src[k*B+j]-v[j];
   for(let i=0;i<4;i++){
    const x=buffers[i+1].getChannelData(c),offset=(i*2+c)*n;
    for(let j=0;j<n;j++){x[j]=pcm[offset+j]/gains[i];other[j]-=x[j];}
   }
  }
  return buffers;
 }
 async get(k){
  if(!this.buffers.has(k)){
   const id=this.track.id;
   const p=block(id,k).then(async data=>{
    if(!data)throw Error('Missing audio');
    return Promise.all(data.map(async pack=>makeBuffer(await unpack(pack))));
   });
   this.buffers.set(k,p);
  }
  return this.buffers.get(k);
 }
 stop(){
  if(this.playing)this.at=this.time;
  this.seq++;this.playing=false;clearInterval(this.timer);
  if(this.ctx){
   const t=this.ctx.currentTime;
   for(const node of this.nodes){
    node.fade.gain.cancelScheduledValues(t);
    node.fade.gain.setTargetAtTime(0,t,.003);
    node.stop(t+.018);
   }
  }
  this.nodes.clear();this.notify();
 }
 async play(){
  if(!this.track)return;
  const seq=++this.seq;
  try{
   await this.unlock();
   if(seq!==this.seq)return;
   if(this.at>=this.max-.005)this.at=0;
   this.next=Math.floor(this.at*SR/B);
   if(this.next<this.ready)await this.get(this.next);
   if(seq!==this.seq)return;
   this.base=this.ctx.currentTime+.025;this.playing=true;
   this.pump(seq);this.timer=setInterval(()=>this.pump(seq),75);this.notify();
  }catch(e){this.stop();this.notify(e);}
 }
 async pump(seq){
  if(this.pumping===seq||seq!==this.seq||!this.playing)return;
  this.pumping=seq;
  try{
   if(this.loop&&this.time>=this.loop[1]){this.seek(this.loop[0]);return;}
   if(this.time>=this.max){this.stop();this.at=0;this.notify();return;}
   const k=Math.floor(this.time*SR/B);
   for(const key of this.buffers.keys())if(key<k-1||key>k+2)this.buffers.delete(key);
   while(this.next<=k+1 && this.next*B<this.track.frames){
    const j=this.next++;
    let chunk,origin=0;
    if(j<this.ready)chunk=await this.get(j);
    else if(this.early.has(j)||this.drafts.has(j))chunk=this.previewAt(j);
    else if(this.source){
     // Never let the unseparated track leak through a solo after a seek.
     if(this.requestPreview&&(this.solo>=0||this.mute.size)){this.next--;this.requestPreview();break;}
     chunk=[this.source];origin=j*B/SR;
    }
    else return;
    if(seq!==this.seq)return;
    const start=Math.max(this.at,j*B/SR),end=Math.min((j+1)*B,this.track.frames)/SR;
    const when=this.base+(start-this.at)/this.speed,late=Math.max(0,this.ctx.currentTime-when);
    if(start+late*this.speed>=end)continue;
    chunk.forEach((buf,i)=>{
     const node=this.ctx.createBufferSource(),fade=node.fade=this.ctx.createGain();
     node.block=j;node.buffer=buf;node.playbackRate.value=this.speed;
     node.connect(fade);
     const gain=chunk.length===1?6:chunk.length===2&&i===1&&this.bandReady?5:i;
     fade.connect(this.gains[gain]);
     if(start===this.at){fade.gain.value=0;fade.gain.setTargetAtTime(1,when+late,.004);}
     this.nodes.add(node);node.onended=()=>{this.nodes.delete(node);node.disconnect();fade.disconnect();};
     node.start(when+late,origin+start-j*B/SR+late*this.speed,end-start-late*this.speed);
    });
   }
  }catch(e){if(seq===this.seq){this.stop();this.notify(e);}}
  finally{if(this.pumping===seq)this.pumping=0;}
 }
 seek(seconds){
  const running=this.playing;this.stop();this.at=Math.max(0,Math.min(this.max,seconds));
  this.requestPreview?.();if(running)this.play();else this.notify();
 }
 replaceUpcoming(k){
  if(!this.playing||this.next<=k)return;
  for(const node of this.nodes)if(node.block>=k)node.stop();
  this.next=k;
  this.pump(this.seq);
 }
 refresh(){if(this.playing)this.seek(this.time);}
 async export(index,custom){
  const track=this.track,levels=custom||this.level.map((_,i)=>index===-1?this.volume(i):Number(i===index));
  const float=index===0;const data=[wavHeader(track.frames,float)];
  for(let k=0;k<Math.ceil(track.frames/B);k++){
   const packed=await block(track.id,k),out=[new Float32Array(packed[0].n),new Float32Array(packed[0].n)];
   for(let i=0;i<partsOf(track).length;i++)if(levels[i]){
    const pair=await unpack(packed[i]);
    for(let c=0;c<2;c++)for(let j=0;j<out[c].length;j++)out[c][j]+=levels[i]*pair[c][j];
   }
   data.push(float?floatPCM(out):pcm(out));
  }
  return new Blob(data,{type:'audio/wav'});
 }
}
