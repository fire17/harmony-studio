// Local estimates for newly separated recordings. Imported song packs use their original annotations.
import {SR,B,unpack} from '../audio.js';
import {block} from '../library.js';
import './pitch.js';
const notes=['C','C#','D','Eb','E','F','F#','G','Ab','A','Bb','B'];
const SIZE=4096,rate=11025;
const windowing=Float32Array.from({length:SIZE},(_,i)=>.5-.5*Math.cos(2*Math.PI*i/SIZE));
const re=new Float32Array(SIZE),im=new Float32Array(SIZE);
const bitReverse=Int32Array.from({length:SIZE},(_,i)=>{let k=0;for(let a=0;a<12;a++){k=k*2+(i&1);i>>=1;}return k;});
const cos=Float32Array.from({length:SIZE/2},(_,i)=>Math.cos(2*Math.PI*i/SIZE));
const sin=Float32Array.from({length:SIZE/2},(_,i)=>-Math.sin(2*Math.PI*i/SIZE));
function chroma(signal,off){
 im.fill(0);
 for(let k=0;k<SIZE;k++)re[bitReverse[k]]=(signal[off+k]||0)*windowing[k];
 for(let width=2;width<=SIZE;width*=2){
  const half=width/2;
  for(let a=0;a<SIZE;a+=width)for(let j=0;j<half;j++){
   const u=a+j,v=u+half,k=j*SIZE/width;
   const x=re[v]*cos[k]-im[v]*sin[k],y=re[v]*sin[k]+im[v]*cos[k];
   re[v]=re[u]-x;im[v]=im[u]-y;re[u]+=x;im[u]+=y;
  }
 }
 const energy=new Float32Array(650),out=new Float32Array(12);
 for(let i=17;i<energy.length;i++)energy[i]=Math.hypot(re[i],im[i]);
 for(let i=20;i<energy.length-1;i++){
  if(energy[i]<.08||energy[i]<energy[i-1]||energy[i]<=energy[i+1])continue;
  const d=.5*(energy[i-1]-energy[i+1])/(energy[i-1]+energy[i+1]-2*energy[i]);
  const note=69+12*Math.log2((i+d)*rate/SIZE/440);
  out[Math.round(note)%12]+=Math.sqrt(energy[i])*(1-Math.abs(note-Math.round(note)));
 }
 const sum=out.reduce((a,x)=>a+x,0);return sum?out.map(x=>x/sum):out;
}
function harmony(bands,duration){
 const global=new Float64Array(12),chords=[];
 for(let i=0;i<bands.length;i++){
  const vector=new Float32Array(12);
  for(let n=0;n<12;n++){
   global[n]+=bands[i][n];vector[n]=bands[i][n]+.3*((bands[i-1]?.[n]||0)+(bands[i+1]?.[n]||0));
  }
  const candidates=[];
  for(let j=0;j<12;j++)for(const third of [3,4]){
   const triad=[vector[j],vector[(j+third)%12],vector[(j+7)%12]];
   const score=triad[0]+.94*triad[1]+.85*triad[2]+.65*Math.min(...triad);
   candidates.push({label:notes[j]+(third===3?'m':''),score});
  }
  candidates.sort((a,b)=>b.score-a.score);
  const best=candidates[0],prev=chords.at(-1);
  if(best.score<.28)continue;
  const t0=i*.5,t1=Math.min(duration,t0+.5);
  if(prev?.label===best.label&&prev.t1===t0)prev.t1=t1;
  else chords.push({t0,t1,label:best.label,unsure:best.score-candidates[1].score<.09});
 }
 const profiles=[[6.35,2.23,3.48,2.33,4.38,4.09,2.52,5.19,2.39,3.66,2.29,2.88],
                 [6.33,2.68,3.52,5.38,2.60,3.53,2.54,4.75,3.98,2.69,3.34,3.17]];
 let best=-Infinity,key=null,mode=null;
 for(const [m,values] of profiles.entries())for(let i=0;i<12;i++){
  const mean=values.reduce((a,b)=>a+b)/12;
  const score=values.reduce((a,v,k)=>a+(v-mean)*global[(i+k)%12],0)/Math.hypot(...values.map(x=>x-mean));
  if(score>best&&score>0){key=notes[i];mode=m?'minor':'major';best=score;}
 }
 return {chords,key,mode};
}
function rhythm(energy){
 const onset=energy.map((x,i)=>Math.max(0,x-(energy[i-1]||0)));
 let best=0,step=0,phase=0;
 for(let n=32;n<104&&n<onset.length/3;n++){
  let a=0,b=0,c=0;
  for(let i=n;i<onset.length;i++){
   const x=onset[i],y=onset[i-n];a+=x*y;b+=x*x;c+=y*y;
  }
  const score=a/Math.sqrt(b*c+1e-12)*Math.exp(-.18*Math.abs(Math.log(n/52)));
  if(score>best){best=score;step=n;}
 }
 const beats=[],downbeats=[];
 if(best<.17||!step)return {bpm:0,beats,downbeats,meter:''};
 let high=-1;
 for(let k=0;k<step;k++){
  let s=0;for(let i=k;i<onset.length;i+=step)s+=onset[i];
  if(s>high){phase=k;high=s;}
 }
 for(let k=phase;k<energy.length;k+=step)beats.push(k/100);
 const patterns=[3,4].map(width=>{
  const totals=Array(width).fill(0),counts=totals.slice();
  beats.forEach((t,i)=>{totals[i%width]+=energy[Math.round(t*100)];counts[i%width]++;});
  const mean=totals.map((sum,i)=>sum/Math.max(1,counts[i])),peak=Math.max(...mean);
  return {width,phase:mean.indexOf(peak),contrast:peak/(mean.reduce((a,b)=>a+b,0)/width+1e-6)};
 });
 const measure=patterns.sort((a,b)=>b.contrast-a.contrast)[0];
 const certain=beats.length>=measure.width*3&&measure.contrast>1.1;
 if(certain)for(let i=measure.phase;i<beats.length;i+=measure.width)downbeats.push(beats[i]);
 return {beats,downbeats,meter:certain?measure.width+'/4 ≈':'≈',bpm:6000/step};
}
function lines(conf,duration){
 const out=[];let a=-1,b=-1;
 for(let i=0;i<=conf.length;i++){
  if(i<conf.length&&conf[i]){if(a<0)a=i;b=i;}
  if(a>=0&&(i-b>38||i-a>=750||i===conf.length)){
   if(b-a>12)out.push({t0:Math.max(0,(a-5)/100),t1:Math.min(duration,(b+9)/100)});
   a=-1;
  }
 }
 return out;
}
function encode(arr){
 const bytes=new Uint8Array(arr.buffer);
 let text='';for(let i=0;i<bytes.length;i+=8192)text+=String.fromCharCode(...bytes.subarray(i,i+8192));
 return btoa(text);
}
async function analyse({id,frames}){
 const length=Math.ceil(frames/SR*100),count=Math.ceil(frames/B);
 const cents=new Int16Array(length).fill(-32768),conf=new Uint8Array(length),energy=new Float32Array(length);
 const bands=[],duration=frames/SR;
 for(let k=0;k<count;k++){
  const [v,d,...band]=await Promise.all((await block(id,k)).map(unpack));
  const n=v[0].length,offset=Math.round(k*B/SR*100),size=Math.round(n*16000/SR);
  const voice=new Float32Array(size);
  for(let j=0;j<size;j++){const i=Math.floor(j*SR/16000);voice[j]=(v[0][i]+v[1][i])*.5;}
  const pitch=globalThis.HarmonyPitch.track(voice,0,Math.floor(size/160),{threshold:.2,gateDb:-46});
  for(let j=0;j<pitch.length&&offset+j<length;j++)if(Number.isFinite(pitch[j])){
   cents[offset+j]=Math.round(pitch[j]);conf[offset+j]=204;
  }
  const backing=new Float32Array(Math.ceil(n/4));
  for(let j=0;j<n;j+=4){
   const idx=offset+Math.floor(j/441);
   if(idx<length)energy[idx]+=Math.abs(d[0][j])+Math.abs(d[1][j]);
   let x=0;
   for(let i=j;i<Math.min(n,j+4);i++)for(const a of band)x+=a[0][i]+a[1][i];
   backing[j>>2]=x/8;
  }
  while(bands.length*.5<(k*B+n)/SR){
   const start=Math.max(0,Math.min(backing.length-SIZE,Math.round((bands.length*.5+.05-k*B/SR)*rate)));
   bands.push(chroma(backing,start));
  }
  postMessage({progress:Math.max(1,Math.round((k+1)/count*100))});
 }
 for(let i=0;i<length;i++)if(conf[i]){
  let j=i;while(j<length&&conf[j])j++;
  if(j-i<7){cents.fill(-32768,i,j);conf.fill(0,i,j);}
  i=j;
 }
 return {schema:1,analysis:{...harmony(bands,duration),...rhythm(energy),phrases:lines(conf,duration),estimated:true},
  melody:{frames:length,cents:encode(cents),conf:encode(conf),minConf:.6}};
}
self.onmessage=e=>analyse(e.data).then(post=>self.postMessage(post),e=>self.postMessage({error:String(e)}));
