importScripts('engine-index.js','layout.js','delivery.js','codec.js','remote.js','engine/ort.wasm.min.js','kim-gpu.js','kim.js');
const cores=navigator.hardwareConcurrency||2;
const resources=navigator.deviceMemory||(/Android|iPhone|iPad/.test(navigator.userAgent)?3:6);
const parallel=cores>=6&&resources>=6;
ort.env.wasm.numThreads=self.crossOriginIsolated?Math.min(parallel?4:6,cores):1;
ort.env.wasm.wasmPaths=new URL('engine/',self.location.href).href;
ort.env.logLevel='error';
// Store large weights as binary16 but execute the original float32 graph.
// Half-precision activations overflow on sustained, high-energy tones.
const lookup=new Float32Array(65536);
for(let i=0;i<65536;i++){
  const e=(i>>10)&31,m=i&1023;
  lookup[i]=(i&32768?-1:1)*(e ? (1+m/1024)*2**(e-15):m*2**-24);
}
async function pack(channels,floor=1){
  const n=channels[0].length;
  const raw=new Uint8Array(n*4);
  let peak=floor;
  for(const c of channels)for(let j=0;j<n;j++)peak=Math.max(peak,Math.abs(c[j]));
  if(!Number.isFinite(peak))throw Error('Non-finite output');
  const gain=32767/peak;
  // Delta + byte shuffle. No additional lossy playback encode.
  for(let ch=0;ch<2;ch++){
    const x=channels[ch]; let last=0;
    for(let j=0;j<n;j++){
      const v=Math.round(x[j]*gain);
      const diff=v-last;last=v;
      raw[ch*n+j]=diff;
      raw[(2+ch)*n+j]=diff>>8;
    }
  }
  let data=raw.buffer;
  if(typeof CompressionStream!=='undefined'){
    const packed=await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer();
    if(packed.byteLength<raw.byteLength)data=packed;
  }
  return {gain,n,data};
}
