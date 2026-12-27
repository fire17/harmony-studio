// A block has 448 hops plus up to 96 hops of network context per side.
// All origins lie on the network's sixteen-hop output grid.
const H=1024,B=448*H,F=256;
function windowBounds(n,k){
 const a=k*B,len=Math.min(B,n-a);
 if(len<=0)throw RangeError('Empty block');
 const frames=Math.floor((n+2048)/H)+1;
 const start=Math.max(0,k*448-96),end=Math.min(Math.ceil(frames/16)*16,k*448+544);
 const left=start*H-2048,right=(end+1)*H;
 return {len,k,left,right,valid:Math.min(frames,end)-start,steps:end-start,offset:k*448-start};
}
async function runtime(bytes,params){
 const module=await WebAssembly.compile(bytes);
 const e=(await WebAssembly.instantiate(module)).exports;
 const floats=(ptr,n)=>new Float32Array(e.memory.buffer,e.ptr(ptr),n);
 const cos=floats(2,4096);
 for(let i=0;i<4096;i++)cos[i]=Math.cos(2*Math.PI*i/4096);
 floats(1,params.byteLength/4).set(new Float32Array(params));
 e.init();
 const input=floats(0,(640+4)*H*2),audio=floats(3,6*B*2);
 return {e,floats,audio,run({steps,valid,offset,len,left},x,y){
   const shift=Math.max(-left,0);
   input.fill(0,0,(steps+4)*H*2);
   for(let i=0;i<x.length;i++){
    input[(i+shift)*2]=x[i];input[(i+shift)*2+1]=y[i];
   }
   const t=performance.now();
   if(e.predict(steps,valid)!==params.byteLength)throw Error('Wrong weights');
   const t1=performance.now();
   e.render(offset,len,valid);
   return [t1-t,performance.now()-t1];
 }};
}
if(typeof module!=='undefined')module.exports={windowBounds,runtime,H,B};
