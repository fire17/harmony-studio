// Playback only. No project identifiers, database or export protocol here.
importScripts('runtime.js');
let net;
async function load(){
 const files=await Promise.all(['net.wasm','model.bin'].map(async f=>{
  const r=await fetch(f);if(!r.ok)throw Error('Missing '+f);return r.arrayBuffer();
 }));
 return runtime(...files);
}
onmessage=async({data:{k,n,x,y}})=>{
 try{
  const {run,audio}=await (net??=load());
  const job=windowBounds(n,k),len=job.len;
  run(job,x,y);
  const voice=[new Float32Array(len),new Float32Array(len)];
  const pcm=new Int16Array(8*len),gains=[];
  for(let i=0;i<2*len;i++)voice[i&1][i>>1]=audio[i];
  for(let j=0;j<4;j++){
   const a=2*(j+1)*B;
   let peak=.001;
   for(let i=0;i<2*len;i++)peak=Math.max(peak,Math.abs(audio[a+i]));
   if(!Number.isFinite(peak))throw Error('Invalid preview');
   const g=32767/peak;
   gains.push(g);
   for(let c=0;c<2;c++)for(let i=0;i<len;i++)pcm[(j*2+c)*len+i]=Math.round(audio[a+i*2+c]*g);
  }
  postMessage({k,voice,band:{n:len,pcm,gains}},[pcm.buffer,...voice.map(x=>x.buffer)]);
 }catch{postMessage({failed:true});}
};
