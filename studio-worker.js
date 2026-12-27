// Self-contained Studio. Reuse the ONNX runtime, GPU kernels and lossless
// block format from the player. The coordinator owns the lifetime of all temporary audio.
importScripts('worker.js');
const B=448*1024,SR=44100,P=3072;
const names=['vocals','drums','bass','guitar','piano','other'];
const bands=[1,0,4,5]; // BS-Roformer-SW emits bass, drums, other, vocals, guitar, piano.
function planes(n,count=2){return Array.from({length:count},()=>new Float32Array(n));}
function peak(pair){
 let m=0;
 for(const x of pair)for(let i=0;i<x.length;i++)m=Math.max(m,Math.abs(x[i]));
 if(!Number.isFinite(m))throw Error('Invalid audio');
 return m;
}
function scale(pair,g){
 if(g!==1)for(const x of pair)for(let i=0;i<x.length;i++)x[i]*=g;
}
function norm(v){return v>.9?.9/v:1;}
async function loudness(mix,pk){
 // When the ceiling already prevents a whole dB of gain no interpolation
 // is needed. Otherwise apply the installed worker's 4x HQ impulse response.
 if(!pk||pk>=.75/10**.05)return 0;
 const n=mix[0].length,hop=SR/10,energy=new Float64Array(Math.ceil(n/hop)+1);
 let total=0,max=0;
 for(let i=0;i<n;i++){
  const s=(mix[0][i]+mix[1][i])*.5;
  total+=s*s;
  if((i+1)%hop===0||i+1===n)energy[Math.ceil((i+1)/hop)]=total;
 }
 for(let i=0;i*hop<Math.max(1,n-2*SR);i++)max=Math.max(max,energy[Math.min(i+20,energy.length-1)]-energy[i]);
 const limit=Math.min(24,Math.floor(-11-10*Math.log10(max/(SR*2)+1e-20)+1e-9));
 if(limit<=0)return 0;
 const taps=new Float32Array(await (await fetch('engine/peak.bin')).arrayBuffer());
 if(taps.length!==772)throw Error('Missing peak filter');
 // Bound each FIR dot product by the largest sample in its complete
 // halo times the sum of absolute coefficients. If that cannot change
 // the whole-dB gain, no interpolation is needed. Tighten this bound
 // with the 12 center taps before evaluating ambiguous positions exactly.
 // The margin exceeds roundoff from summing 193 binary64 terms.
 let high=0;
 const guard=1-1e-9,ceiling=.75/10**(limit/20),tails=[],norms=[];
 for(let p=0;p<772;p+=193){
  let sum=0,tail=0;
  for(let j=0;j<193;j++){
   const t=Math.abs(taps[p+j]);sum+=t;
   if(j<91||j>=103)tail+=t;
  }
  tails.push(tail);norms.push(sum);
 }
 const maxNorm=Math.max(...norms),stop=.75/10**.05;
 let yieldBy=performance.now()+12;
 for(const x of mix)for(let base=0;base<n;base+=256){
  if(!(base%16384)&&performance.now()>yieldBy){
   await new Promise(resolve=>setTimeout(resolve,0));yieldBy=performance.now()+12;
  }
  const end=Math.min(base+256,n);
  let bound=0;
  for(let j=Math.max(0,base-96);j<Math.min(n,end+96);j++)bound=Math.max(bound,Math.abs(x[j]));
  if(bound*maxNorm<guard*Math.max(high,ceiling))continue;
  for(let i=base;i<end;i++){
   const a=Math.max(0,96-i),b=Math.min(193,n+96-i);
   for(let h=0;h<4;h++){
    const cut=guard*Math.max(high,ceiling),p=193*h;
    if(norms[h]*bound<cut)continue;
    if(i>=5&&i+6<n&&tails[h]*bound<cut){
     let middle=0;
     for(let j=91;j<103;j++)middle+=x[i-96+j]*taps[p+j];
     if(Math.abs(middle)+tails[h]*bound<cut)continue;
    }
    let v=0;
    for(let j=a;j<b;j++)v+=x[i-96+j]*taps[p+j];
    high=Math.max(high,Math.abs(v));
   }
   if(high>=stop)return 0;
  }
 }
 return Math.max(0,Math.min(limit,Math.floor(20*Math.log10(.75/high)+1e-9)));
}
function schedule(n,sw){
 const size=(sw?512:441)*(n<441000?255:sw?800:1100),stride=sw?size/2:size;
 const starts=[];
 for(let i=0;i<n-size;i+=stride)starts.push(i);
 starts.push(Math.max(0,n-size));
 return {size,starts};
}
// Before any samples are rescaled in place, find identical analysis
// windows. A cheap fingerprint only filters candidates. Confirm all bits
// of BOTH channels including the full context before sharing a prediction.
function matchingWindows(source,size,starts){
 const words=source.map(x=>new Uint32Array(x.buffer,x.byteOffset,x.length));
 const first=new Map(),next=new Map();
 if(starts.length<2)return next;
 function equal(a,b){
  for(const x of words)for(let j=0;j<size;j++)if(x[a+j]!==x[b+j])return false;
  return true;
 }
 for(let i=0;i<starts.length;i++){
  const a=starts[i];
  let h=0;
  for(const x of words)for(let j=0;j<size;j+=4093)h=Math.imul(h^x[a+j],16777619);
  const prev=first.get(h);
  if(prev!==undefined&&equal(a,starts[prev]))next.set(prev,i);
  first.set(h,i);
 }
 return next;
}
async function separate(source,sw,emit,{ahead,cached=[],record=false}={}){
 await checkpoint.prepare(sw);
 const n=source[0].length,{size,starts}=schedule(n,sw);
 const weights=new Float32Array(size),window=Float32Array.from({length:size},(_,i)=>.54-.46*Math.cos(2*Math.PI*i/(size-1)));
 const acc=planes(size,sw?12:2),block=planes(B,acc.length);
 const stage=sw?'sw':'kim',net=sw?SWModel:Kim;
 // Backpressure is bounded to one prepared input and one pending GPU result.
 // Narrow-memory devices run the same graph with a single window.
 const pipeline=!self.harmonyCompact&&resources>=8&&cores>=6&&!/Android|iPhone|iPad/i.test(navigator.userAgent)
    &&!!(await KimGPU.init(sw));
 const repeats=record?new Map():matchingWindows(source,size,starts);
 const reuse=new Map(),limit=resources>=8?3:1;
 const canStart=i=>i<starts.length&&!cached[i]&&!reuse.has(i)&&repeats.get(i-1)!==i;
 const input=i=>source.map(x=>x.subarray(starts[i],starts[i]+size));
 function progress(i){
  let last=-1;
  return f=>{
   if(record||Math.floor(f*10)===last)return;
   last=Math.floor(f*10);
   postMessage({stage,index:i,total:starts.length,sub:f});
  };
 }
 function submit(frame,i){
  // A GPU failure may arrive while the CPU is analyzing another window.
  // Observe the rejection immediately, then surface it at the ordered drain.
  return net.dispatch(frame,progress(i)).then(synth=>({synth}),error=>({error}));
 }
 let pending=null;
 for(let i=0;i<starts.length;i++){
  const a=starts[i],end=starts[i+1]??n;
  let prediction=cached[i]||reuse.get(i);
  if(reuse.delete(i))self.reused[+sw]++;
  if(!prediction){
   if(!pipeline)prediction=await net.infer(input(i),progress(i));
   else{
    if(!pending)pending=submit(await net.analyze(input(i)),i);
    // Never reorder a vocal window past the first instrument preview.
    const more=canStart(i+1)&&!(i===1&&ahead);
    let following;
    if(more){
     await new Promise(r=>setTimeout(r,0));
     following=await net.analyze(input(i+1));
    }
    const completed=await pending;
    if(completed.error)throw completed.error;
    pending=more?submit(following,i+1):null;
    if(pending)await new Promise(r=>setTimeout(r,0));
    prediction=completed.synth();
   }
  }
  if(repeats.has(i)&&reuse.size<limit)reuse.set(repeats.get(i),prediction);
  cached[i]=record?prediction:null;
  const result=sw?prediction.flat():prediction;
  const used=Math.floor(Math.min(size,n-a)/(sw?512:441))*(sw?512:441);
  for(let j=0;j<used;j++)weights[j]+=window[j];
  for(let k=0;k<acc.length;k++){
   const y=acc[k],x=result[k];
   for(let j=0;j<used;j++)y[j]+=x[j]*window[j];
  }
  // A tail-aligned window can move backwards. Emit only the settled prefix.
  for(let t=a;t<end;){
   const at=t%B,len=Math.min(end-t,B-at);
   for(let k=0;k<acc.length;k++){
    const y=acc[k],x=block[k];
    for(let j=0;j<len;j++)x[at+j]=y[t-a+j]/Math.max(weights[t-a+j],1e-10);
   }
   t+=len;
   if(t%B===0||t===n)emit(block.map(x=>x.subarray(0,at+len)),Math.floor((t-1)/B));
  }
  for(const y of [weights,...acc]){y.copyWithin(0,end-a);y.fill(0,size-(end-a));}
  if(!record)postMessage({stage,index:i+1,total:starts.length});
  if(i===1&&ahead){
   postMessage({stage,index:i+1,total:starts.length,ahead:true});
   await ahead();
  }
 }
}
function audition(raw,k,level){
 const n=raw[0].length,pcm=new Int16Array(n*8),gains=[];
 for(let i=0;i<4;i++){
  const p=bands[i]*2;
  const g=32767/Math.max(.001,peak([raw[p],raw[p+1]]));
  gains.push(g*level);
  for(let c=0;c<2;c++){
   const x=raw[p+c];
   for(let j=0;j<n;j++)pcm[(i*2+c)*n+j]=Math.round(x[j]*g);
  }
 }
 postMessage({band:{n,pcm,gains},k},[pcm.buffer]);
}
// The original worker folds an inactive drum estimate into bass only when
// 90% of its one-sided DFT energy lies below 150 Hz. Compute just those bins.
// Expand the phase within 64-sample groups, then use chirp-Z convolution.
// |phase| < 0.68, so the 12-term expansion has absolute error < 3e-11.
function drumSpectrum(n){
 const groups=Math.ceil(n/64),bins=Math.ceil(n*150/SR),depth=12;
 const moments=Array.from({length:depth},()=>new Float64Array(groups));
 let energy=0,dc=0,nyquist=0;
 function add(i,sample){
  const b=Math.floor(i/64),z=((i%64)-31.5)/32;
  energy+=sample*sample;dc+=sample;nyquist+=(i&1)?-sample:sample;
  let value=sample;
  for(let k=0;k<depth;k++){moments[k][b]+=value;value*=z;}
 }
 function fraction(){
  if(!energy)return 0;
  const size=2**Math.ceil(Math.log2(groups+bins-1)),vec=()=>new Float64Array(size);
  const cos=Float64Array.from({length:size},(_,i)=>Math.cos(2*Math.PI*i/size));
  const rev=new Uint32Array(size);
  for(let i=1;i<size;i++)rev[i]=(rev[i>>1]>>1)|((i&1)*size/2);
  function fft(r,m,sign){
   for(let i=1;i<size;i++){
    const j=rev[i];if(j<=i)continue;
    let x=r[i],y=m[i];r[i]=r[j];m[i]=m[j];r[j]=x;m[j]=y;
   }
   for(let step=1;step<size;step*=2){
    const hop=size/(step*2);
    for(let base=0;base<size;base+=step*2)for(let i=base,p=0;i<base+step;i++,p+=hop){
     const j=i+step,c=cos[p],s=cos[p+size/4]*sign;
     const x=c*r[j]-s*m[j],y=c*m[j]+s*r[j];
     r[j]=r[i]-x;m[j]=m[i]-y;r[i]+=x;m[i]+=y;
    }
   }
  }
  const br=vec(),bi=vec(),r=vec(),m=vec(),cr=vec(),ci=vec();
  const angle=Math.PI*64/n;
  for(let i=0;i<groups;i++){
   const c=cr[i]=Math.cos(angle*i*i),s=ci[i]=Math.sin(angle*i*i);
   if(i<bins){br[i]=c;bi[i]=s;}
   if(i){br[size-i]=c;bi[size-i]=s;}
  }
  fft(br,bi,1);
  const real=new Float64Array(bins),imag=new Float64Array(bins);
  for(let j=depth-1;j>=0;j--){
   for(let i=0;i<groups;i++){r[i]=cr[i]*moments[j][i];m[i]=-ci[i]*moments[j][i];}
   r.fill(0,groups);m.fill(0,groups);fft(r,m,1);
   for(let i=0;i<size;i++){
    const x=r[i],y=m[i];
    r[i]=x*br[i]-y*bi[i];m[i]=x*bi[i]+y*br[i];
   }
   fft(r,m,-1);
   for(let i=0;i<bins;i++){
    const scale=angle*i/(j+1),x=real[i];
    real[i]=r[i]/size+imag[i]*scale;imag[i]=m[i]/size-x*scale;
   }
  }
  let power=0;
  for(let i=0;i<bins;i++)power+=real[i]**2+imag[i]**2;
  return power*2/(n*energy+dc*dc+(n%2?0:nyquist*nyquist));
 }
 return {add,fraction};
}
function statistics(n){
 const peaks=new Float64Array(6),values=new Float64Array(6),gram=new Float64Array(36),cross=new Float64Array(6);
 const mono=Array.from({length:6},()=>new Float64Array(Math.ceil(n/SR)));
 let mixPower=0;
 const drums=drumSpectrum(n);
 return {
  add(raw,k,backing,vocal){
   const len=raw[0].length;
   for(let j=0;j<len;j++){
    const t=k*B+j;
    for(let s=0;s<6;s++){
     const m=.5*(raw[2*s][j]+raw[2*s+1][j]);
     mono[s][Math.floor(t/SR)]+=m*m;
     if(s===1)drums.add(t,m);
    }
    for(let c=0;c<2;c++){
     const b=backing[c][t],v=vocal[c][t];
     mixPower+=(b+v)**2;
     for(let s=0;s<6;s++){
      const x=values[s]=raw[2*s+c][j];
      peaks[s]=Math.max(peaks[s],Math.abs(x));cross[s]+=x*b;
      for(let r=0;r<=s;r++)gram[6*s+r]+=values[r]*x;
     }
    }
   }
  },
  finish(G){
   const gains=peaks.map(norm);
   let num=0,den=0;
   for(let s=0;s<6;s++){
    num+=cross[s]*gains[s];
    for(let r=0;r<=s;r++)den+=gram[6*s+r]*gains[r]*gains[s]*(r===s?1:2);
   }
   const active=[true,true,true,true,true,true];
   for(let s=0;s<6;s++)gains[s]*=den>0?num/den:1;
   for(const i of [1,3,4]){
    const s=bands[i-1],a=gains[s]**2;
    let count=0;
    for(let sec=0;sec<Math.floor(n/SR);sec++)if(mono[s][sec]*a*G*G/SR>10**-4.5)count++;
    active[i]=count>0&&count>=.08*Math.floor(n/SR)&&gram[s*7]*a>mixPower*1e-5;
   }
   return {gains,active,mergeBass:!active[1]&&drums.fraction()>=.9};
  }
 };
}
async function dsp(){
 const response=await fetch('engine/restore.wasm');
 const {instance:{exports:d}}=await WebAssembly.instantiate(await response.arrayBuffer());
 const cos=new Float64Array(d.memory.buffer,d.ptr(10),4096);
 for(let i=0;i<4096;i++)cos[i]=Math.cos(i*2*Math.PI/4096);
 d.init();
 return {d,input:Array.from({length:6},(_,i)=>new Float32Array(d.memory.buffer,d.ptr(i),B+P*2)),
  correction:Array.from({length:4},(_,i)=>new Float32Array(d.memory.buffer,d.ptr(6+i),B))};
}
let restoreRuntime;
async function renderBlock({chunks,backing,vocal,settings,G,k,last}){
 const {d,input,correction}=await (restoreRuntime??=dsp());
 const {active,gains,mergeBass}=settings;
 const mask=active.slice(1).reduce((bits,on,i)=>bits|(+on<<i),0);
 const len=vocal[0].length;
 // Keep a three-hop halo on both sides. Rebuild the same values at each
 // boundary, even when adjacent blocks run in different workers.
 const raw=await Promise.all(chunks.map(async chunk=>{
  const data=await chunk.blob.arrayBuffer();
  return {...chunk,src:Array.from({length:12},(_,i)=>new Float32Array(data,i*chunk.length*4,chunk.length))};
 }));
 const output=planes(len,12);
 let err=0,power=0;
 for(let c=0;c<2;c++){
  for(const x of input)x.fill(0);
  const b=backing[c],v=vocal[c];
  for(const {src,length,at} of raw){
   for(let j=0;j<length;j++){
    const t=at+j;
    let rest=src[4+c][j]*gains[2]+src[6+c][j]*gains[3],sum=0;
    for(let i=0;i<4;i++){
     const s=bands[i],sample=src[s*2+c][j]*gains[s];sum+=sample;
     if(active[i+1])input[i][t]+=sample;
     else if(!i&&mergeBass)input[1][t]+=sample;
     else rest+=sample;
    }
    input[4][t]=rest;
    input[5][t]=b[t]-sum-src[4+c][j]*gains[2]-src[6+c][j]*gains[3];
   }
  }
  d.restore(len,mask,+(k===0),+last);
  for(let j=0;j<len;j++){
   const t=P+j;
   output[c][j]=v[j]*G;
   let sum=0;
   for(let s=0;s<4;s++)sum+=(output[2*s+2+c][j]=(input[s][t]+correction[s][j])*G);
   const other=output[10+c][j]=b[t]*G-sum;
   err+=((b[t]+v[j])*G-sum-other-output[c][j])**2;
   power+=((b[t]+v[j])*G)**2;
  }
 }
 const voice=new Float32Array(2*len);voice.set(output[0]);voice.set(output[1],len);
 const packs=[{n:len,float:true,data:voice.buffer},...await Promise.all([1,2,3,4,5].map(i=>pack(output.slice(2*i,2*i+2),.001)))];
 return {err,power,k,packs};
}
function renderer(parallel){
 let worker;
 if(parallel)try{worker=new Worker('studio-worker.js',{name:'harmony-restore'});}catch{}
 const close=()=>{worker?.terminate();worker=null;};
 async function run(job){
  if(worker)try{
   return await new Promise((resolve,reject)=>{
    worker.onerror=e=>{e.preventDefault();reject(Error(e.message));};
    worker.onmessageerror=reject;
    worker.onmessage=({data})=>data.error?reject(Error(data.error)):resolve(data);
    worker.postMessage(job);
   });
  }catch{close();}
  // A browser can deny nested workers. The immutable input is still here.
  return renderBlock(job);
 }
 return {run,close};
}
async function finalize(blobs,backing,vocal,settings,G){
 const n=vocal[0].length;
 const wide=!self.harmonyCompact&&resources>=8&&cores>=6&&!/Android|iPhone|iPad/i.test(navigator.userAgent);
 const count=wide?Math.min(blobs.length,4,Math.floor(cores/2)):1;
 const pool=Array.from({length:count},()=>renderer(count>1)),pending=[];
 function edge(k,end,at){
  const size=Math.min(n-k*B,B),length=Math.min(P,size),offset=end?size-length:0;
  const blob=new Blob(Array.from({length:12},(_,i)=>{
   const a=4*(i*size+offset);
   return blobs[k].slice(a,a+4*length);
  }));
  return {blob,length,at};
 }
 function submit(k){
  const a=k*B,length=Math.min(B,n-a),stop=a+length;
  const chunks=[{blob:blobs[k],length,at:P}];
  if(k)chunks.unshift(edge(k-1,true,0));
  if(stop<n)chunks.push(edge(k+1,false,P+length));
  const pad=backing.map(x=>{
   const y=new Float32Array(length+2*P);
   y.set(x.subarray(Math.max(0,a-P),stop+P),a?0:P);
   return y;
  });
  const job={k,last:stop===n,chunks,backing:pad,vocal:vocal.map(x=>x.slice(a,stop)),settings,G};
  if(k)blobs[k-1]=null;
  if(stop===n)blobs[k]=null;
  return pool[k%count].run(job).catch(error=>({error}));
 }
 let err=0,power=0;
 try{
  for(let i=0;i<count;i++)pending.push(submit(i));
  // Drain in order, with one outstanding job per lane. The library receives
  // exactly the same contiguous sequence as on the single-worker path.
  for(let k=0;k<blobs.length;k++){
   const result=await pending.shift();
   if(result.error)throw result.error;
   if(result.k!==k)throw Error('Unexpected restoration block');
   err+=result.err;power+=result.power;
   const {packs}=result;
   postMessage({k,packs},packs.map(p=>p.data));
   if(k+count<blobs.length)pending.push(submit(k+count));
  }
 }finally{for(const r of pool)r.close();}
 return 10*Math.log10(Math.max(1e-20,err/Math.max(power,1e-20)));
}
async function studio({mix,preview,quick,compact}){
 const n=mix[0].length;
 if(n<2048)throw Error('Audio too short');
 self.harmonyCompact=compact;self.harmonyLongJob=n>60*SR;self.reused=[0,0];
 const pk=peak(mix),s=norm(pk);
 // The asynchronous scan runs only for quieter material, where s is 1.
 // It reads the unmodified signal and must finish before we remove vocals.
 const measurement=loudness(mix,pk).then(db=>({db}),error=>({error}));
 scale(mix,s);
 const voice=planes(n),cached=[];
 let earlyScale;
 async function ahead(){
  const prefix=mix.map((x,c)=>x.slice(0,819200).map((v,i)=>v-voice[c][i]));
  earlyScale=norm(peak(prefix));scale(prefix,earlyScale);
  await separate(prefix,true,(raw,k)=>{if(k===0)audition(raw,k,earlyScale*s);},{cached,record:true});
 }
 await separate(mix,false,(pair,k)=>{
  pair.forEach((x,c)=>voice[c].set(x,k*B));
  if(preview){const v=pair.map(x=>x.map(y=>y/s));postMessage({voice:v,k},v.map(x=>x.buffer));}
 },{ahead:preview&&!quick&&n>=3*485100?ahead:null});
 Kim.release();await KimGPU.release(false);
 const measured=await measurement;
 if(measured.error)throw measured.error;
 const gainDb=measured.db,G=10**(gainDb/20);
 // Kim's second output is the exact residual. Undoing the common gain is
 // equivalent to fitting both components to the source.
 for(let c=0;c<2;c++)for(let i=0;i<n;i++)mix[c][i]-=voice[c][i];
 const backingScale=norm(peak(mix)),level=backingScale*s;
 if(earlyScale!==backingScale)cached.length=0;
 scale(mix,backingScale);scale(voice,1/s);
 const stats=statistics(n),blobs=[];
 await separate(mix,true,(raw,k)=>{
  if(preview&&(k!==0||!earlyScale))audition(raw,k,level);
  for(let c=0;c<2;c++)scale([mix[c].subarray(k*B,k*B+raw[0].length)],1/level);
  stats.add(raw,k,mix,voice);
  blobs.push(new Blob(raw));
 },{cached});
 SWModel.release();await KimGPU.release(true);
 postMessage({stage:'combine'});
 const settings=stats.finish(G);
 const nullDb=await finalize(blobs,mix,voice,settings,G);
 if(!Number.isFinite(nullDb)||nullDb>-60)throw Error('Reconstruction failed');
 postMessage({done:true,reused:self.reused,gainDb,kept:names.filter((_,i)=>settings.active[i]),nullDb});
}
if(self.name==='harmony-restore'){
 onmessage=({data})=>renderBlock(data)
   .then(result=>postMessage(result,result.packs.map(p=>p.data)))
   .catch(e=>postMessage({error:String(e)}));
}else onmessage=({data})=>studio(data).catch(e=>postMessage({error:String(e.stack||e.message).slice(0,700)}));
