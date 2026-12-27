import {B,SR,makeBuffer} from './audio.js';
// One in-flight slice, at most the current and next block retained. A seek
// changes the queue immediately. The Studio worker always owns the final mix.
export function audition(mix,signal,update){
 let worker;
 try{worker=new Worker(new URL('./preview/worker.js',import.meta.url));}catch{return;}
 const source=mix.source,n=source.length;
 let busy=false,timer;
 const close=()=>{
  signal.removeEventListener('abort',close);
  clearInterval(timer);worker?.terminate();worker=null;
  mix.drafts.clear();mix.requestPreview=null;
 };
 signal.addEventListener('abort',close,{once:true});
 const tick=()=>{
  if(!worker||busy||mix.source!==source)return;
  const now=Math.floor(mix.time*SR/B);
  for(const k of mix.drafts.keys())if(k<now||k>now+1||k<mix.bandReady)mix.drafts.delete(k);
  if(mix.bandReady*B>=n){close();return;}
  for(let k=now;k<=now+1&&k*B<n;k++){
   if(k<mix.bandReady||mix.drafts.has(k))continue;
   const from=Math.max(0,k*B-96*1024-2048),to=Math.min(n,(k+1)*B+97*1024);
   const [x,y]=[0,1].map(c=>source.getChannelData(c%source.numberOfChannels).slice(from,to));
   busy=true;
   worker.postMessage({k,n,x,y},[x.buffer,y.buffer]);
   break;
  }
 };
 worker.onmessage=({data:{failed,k,voice,band}})=>{
  if(!worker||mix.source!==source)return;
  busy=false;
  if(failed){close();update(-1);return;}
  const now=Math.floor(mix.time*SR/B);
  if(k>=now&&k<=now+1&&k>=mix.bandReady){
   mix.drafts.set(k,{voice:makeBuffer(voice),...band});
   update(k);
  }
  tick();
 };
 worker.onerror=e=>{e.preventDefault();close();update(-1);};
 mix.requestPreview=tick;
 timer=setInterval(tick,350);tick();
 return close;
}
