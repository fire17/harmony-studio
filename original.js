// The bundled loopback server can run the full original checkpoints directly.
// No path, browser cookie, source file name or URL crosses this endpoint.
import {B,PARTS,unpack,SR} from './audio.js';
import {block} from './library.js';
export async function remix(track,signal){
 const audio=new AudioBuffer({sampleRate:SR,numberOfChannels:2,length:track.frames});
 const channels=[audio.getChannelData(0),audio.getChannelData(1)];
 for(let k=0;k*B<track.frames;k++){
  signal.throwIfAborted();
  const packs=await block(track.id,k);
  if(!packs)throw Error('Saved audio is incomplete');
  const parts=await Promise.all(packs.map(unpack));
  for(let c=0;c<2;c++)for(let j=0;j<packs[0].n;j++){
   let sum=0;
   for(const part of parts)sum+=part[c][j];
   channels[c][k*B+j]=sum;
  }
 }
 return audio;
}

export async function original(audio,options){
 if(!window.harmonyOriginal)return portable(audio,options);
 const channels=[0,1].map(i=>audio.getChannelData(i%audio.numberOfChannels));
 let response;
 try{response=await fetch('api/original',{method:'POST',body:new Blob(channels),
  signal:options.signal,headers:{'X-Harmony':'studio','X-Harmony-Key':options.key||'','X-Harmony-Preview':options.band?'band':''}});
 }catch(e){if(options.signal?.aborted)throw e;return portable(audio,options);}
 if(response.status===503||response.status===404)return portable(audio,options);
 if(!response.ok)throw Error(response.status===409?'Studio is busy':'Original engine unavailable');
 const reader=response.body.getReader();
 let chunk=new Uint8Array(),offset=0;
 async function bytes(n){
  if(!Number.isInteger(n)||n<0||n>32e6)throw Error('Invalid studio response');
  const value=new Uint8Array(n);
  for(let at=0;at<n;){
   if(offset===chunk.length){
    const data=await reader.read();if(data.done)throw Error('Studio stopped before the mix was complete');
    chunk=data.value;offset=0;
   }
   const size=Math.min(n-at,chunk.length-offset);
   value.set(chunk.subarray(offset,offset+size),at);offset+=size;at+=size;
  }
  return value;
 }
 const decoder=new TextDecoder();
 let expected=0;
 try{
  while(true){
   const size=new DataView((await bytes(4)).buffer).getUint32(0,true);
   if(size>8192)throw Error('Invalid studio header');
   const msg=JSON.parse(decoder.decode(await bytes(size)));
   const {kind,index,total}=msg;
   if(kind==='voice'){
    const n=Math.min(B,audio.length-index*B);
    if(msg.size!==n*8)throw Error('Invalid preview');
    if(options.preview){
     const buf=(await bytes(msg.size)).buffer;
     options.preview([new Float32Array(buf,0,n),new Float32Array(buf,4*n,n)],index);
    }else await bytes(msg.size);
   }else if(kind==='band'){
    const n=Math.min(B,audio.length-index*B);
    if(!options.band||msg.size!==16*n||msg.gains?.length!==4||!msg.gains.every(g=>g>0&&Number.isFinite(g)))throw Error('Invalid instrument preview');
    options.band({n,pcm:new Int16Array((await bytes(msg.size)).buffer),gains:msg.gains},index);
   }else if(kind==='block'){
    const n=msg.frames;
    if(index!==expected||n!==Math.min(B,audio.length-B*index)||msg.lengths.length!==PARTS.length||msg.lengths[0]!==n*8)throw Error('Incomplete studio block');
    const packs=[];
    for(const [i,len] of msg.lengths.entries()){
     if(!len||(i>0&&len>4*n))throw Error('Invalid block size');
     packs.push({n,gain:msg.gains[i],float:i===0,data:(await bytes(len)).buffer});
    }
    await options.write(index,packs);
    expected++;
    options.stage?.('combine',expected,Math.ceil(audio.length/B),.9+.1*expected/Math.ceil(audio.length/B));
   }else if(kind==='done'){
    if(expected!==Math.ceil(audio.length/B)||!Number.isFinite(msg.nullDb))throw Error('Missing studio audio');
    options.report?.(msg);
    return Math.pow(10,msg.nullDb/20);
   }else if(kind==='kim'||kind==='sw'){
    const f=total?index/total:0;
    options.stage?.(msg.ahead?'lead':kind,index,total,kind==='kim'?.3*f:.3+.6*f);
   }else if(kind==='combine'||kind==='loading'){
    options.stage?.(kind,0,0,kind==='loading'?0:.9);
   }else throw Error('Unknown studio message');
  }
 }finally{await reader.cancel().catch(()=>{});}
}

// The same two networks run in an isolated worker when there is no native
// accelerator. A completed block is acknowledged only after its write commits.
export async function portable(audio,options){
 const worker=new Worker(new URL('./studio-worker.js',import.meta.url));
 const signal=options.signal,count=Math.ceil(audio.length/B);
 return new Promise((resolve,reject)=>{
  let expected=0,closed=false,queue=Promise.resolve();
  const end=(error,value)=>{
   if(closed)return;
   closed=true;
   worker.terminate();signal?.removeEventListener('abort',cancel);
   if(error)reject(error);else resolve(value);
  };
  const cancel=()=>end(new DOMException('Cancelled','AbortError'));
  if(signal?.aborted)return cancel();
  signal?.addEventListener('abort',cancel,{once:true});
  worker.onerror=e=>end(Error(e.message||'Studio worker unavailable'));
  worker.onmessage=({data:m})=>{
   queue=queue.then(async()=>{
    if(closed)return;
    if(m.error)throw Object.assign(Error(m.error),{model:/checkpoint|fetch|quota|cache/i.test(m.error)});
    if(m.installation)return options.install?.(m);
    if(m.voice)return options.preview?.(m.voice,m.k);
    if(m.band)return options.band?.(m.band,m.k);
    if(m.stage){
     const f=m.total?(m.index+(m.sub||0))/m.total:0;
     return options.stage?.(m.ahead?'lead':m.stage,m.index,m.total,m.stage==='kim'?.3*f:m.stage==='sw'?.3+.6*f:.9);
    }
    if(m.packs){
     if(m.k!==expected||m.packs.length!==6||m.packs.some(p=>p.n!==Math.min(B,audio.length-m.k*B)))throw Error('Invalid studio block');
     await options.write(expected++,m.packs);
     options.stage?.('combine',expected,count,.9+.1*expected/count);
     return;
    }
    if(!m.done||expected!==count||!Number.isFinite(m.nullDb))throw Error('Incomplete studio output');
    options.report?.(m);
    end(null,10**(m.nullDb/20));
   }).catch(end);
  };
  try{
   const mix=[0,1].map(i=>audio.getChannelData(i%audio.numberOfChannels).slice());
   worker.postMessage({mix,compact:!!options.compact||navigator.maxTouchPoints>1,quick:!!options.quick,preview:!!options.band},mix.map(a=>a.buffer));
  }catch(e){end(e);}
 });
}
