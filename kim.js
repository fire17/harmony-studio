// Kim and SW share a three-stage interface. A prepared window owns its
// spectrum and feature buffer. Reconstruction starts only once inference
// is complete and can run while the next window is dispatched.
function RoFormer(sw=false){
 const N=2048,F=1025,H=sw?512:441,A=sw?62:60,D=sw?256:384,L=sw?24:12,outputs=sw?6:1,step=4*F;
 async function stereo(denom){
  const response=await fetch('engine/roformer.wasm');
  const {instance:{exports:d}}=await WebAssembly.instantiate(await response.arrayBuffer());
  const at=(id,n)=>new Float32Array(d.memory.buffer,d.ptr(id),n);
  const cos=new Float64Array(d.memory.buffer,d.ptr(2),N),hann=at(3,N);
  for(let i=0;i<N;i++){
   cos[i]=Math.cos(2*Math.PI*i/N);
   hann[i]=(1-Math.cos(2*Math.PI*i/N))/2;
  }
  new Uint8Array(d.memory.buffer,d.ptr(6),F).set(denom);
  d.init();
  const frame=at(4,step),mask=at(5,step);
  return {
   analyze(input,T,len){
    if(len<2048||len>485100||input[1].length!==len)throw Error('Invalid inference window');
    const stft=new Float32Array(T*step);
    for(let c=0;c<2;c++)at(c,len).set(input[c]);
    for(let t=0;t<T;t++){
     d.analyze(t*H,len);stft.set(frame,t*step);
    }
    return stft;
   },
   synth(stft,masks,T,len){
    const results=[];
    for(let h=0;h<outputs;h++){
     d.reset(len,+(h===0));
     for(let t=0;t<T;t++){
      const p=(h*T+t)*step;
      frame.set(stft.subarray(t*step,(t+1)*step));
      mask.set(masks.subarray(p,p+step));
      d.synth(t*H,len,+(h===0));
     }
     d.finish(len,(T-1)*H);
     results.push([at(0,len).slice(),at(1,len).slice()]);
    }
    return sw?results:results[0];
   }
  };
 }
 const tensor=(a,dims)=>new ort.Tensor('float32',a,dims);
 const file=async name=>{
  const res=await fetch('engine/'+(sw?'sw/':'kim/')+name);
  if(!res.ok)throw Error('Missing Kim '+name);
  return res;
 };
 async function weights(name){
  return checkpoint.weights(sw,name,tensor);
 }
 async function graph(name){
  return ort.InferenceSession.create(await (await file(name+'.onnx')).arrayBuffer(),
    {executionProviders:['wasm'],enableCpuMemArena:false,enableMemPattern:false,graphOptimizationLevel:'basic'});
 }
 function rotation(n,base){
  const c=new Float32Array(n*64),s=new Float32Array(n*64);
  for(let t=0;t<n;t++)for(let j=0;j<64;j++){
   const angle=Math.fround(t*base[j>>1]);
   c[t*64+j]=Math.cos(angle);s[t*64+j]=Math.sin(angle)*(j%2?1:-1);
  }
  return {cos:tensor(c,[n,1,64]),sin:tensor(s,[n,1,64])};
 }
 let ready,bands;
 const hostWeights=(navigator.deviceMemory||0)>=8&&!/Android|iPhone|iPad/i.test(navigator.userAgent)?new Map():null;
 function cpuWeights(name){
  if(!hostWeights)return weights(name);
  if(!hostWeights.has(name))hostWeights.set(name,weights(name));
  return hostWeights.get(name);
 }
 async function init(){
  const {regions,rotary}=await (await file('bands.json')).json();
  const denom=new Uint8Array(F);
  for(const [start,d] of regions)for(let f=start;f<start+d/4;f++)denom[f]++;
  if(sw&&denom.some(value=>value!==1))throw Error('Invalid instrument band layout');
  return {regions,rotary,dsp:await stereo(denom),encode:await graph('encode'),layer:await graph('layer'),mask:await graph('mask')};
 }
 async function analyze(input){
  const gpu=KimGPU.init(sw);
  const {regions,rotary,dsp,encode,layer,mask}=await (ready??=init());
  const len=input[0].length,T=Math.floor(len/H)+1;
  const stft=dsp.analyze(input,T,len);
  const features=new Float32Array(A*T*D),w=await (bands??=weights('bands'));
  for(let b=0;b<A;b++){
   const [start,d]=regions[b],band=new Float32Array(T*d);
   for(let t=0;t<T;t++){const p=t*step+start*4;band.set(stft.subarray(p,p+d),t*d);}
   const {y}=await encode.run({x:tensor(band,[T,d]),gamma:w[b+'gamma'],w:w[b+'w'],b:w[b+'b']});
   features.set(y.data,b*T*D);y.dispose();
  }
  const angles=[rotation(T,rotary),rotation(A,rotary)];
  return {gpu,stft,features,angles,T,len};
 }
 async function dispatch(frame,progress){
  const {gpu,stft,features,angles,T,len}=frame;
  const {regions,dsp,layer,mask}=await ready;
  let result;
  const fast=await gpu;
  if(fast)try{result=await fast(features,T,angles,regions,weights,progress);}
  catch(error){console.warn('GPU fallback',String(error));KimGPU.disable(sw);}
  if(sw&&result)return ()=>dsp.synth(stft,result,T,len);
  const masks=new Float32Array(T*step*outputs);
  if(result){
   let pos=0;
   for(const [start,d] of regions)for(let h=0;h<outputs;h++)for(let t=0;t<T;t++)for(let j=0,p=(h*T+t)*step+start*4;j<d;j++)masks[p+j]+=result[pos++];
   result=null;
  }else{
  for(let stage=0;stage<L;stage++){
   const freq=stage%2,n=freq?A:T,groups=freq?T:A;
   const stride=Math.max(1,Math.min(groups,Math.floor(1500/n)));
   const params={...await cpuWeights('t'+stage),...angles[freq?1:0]};
   const final=sw&&params.final;
   if(sw)delete params.final;
   for(let i=0;i<groups;i+=stride){
    const size=Math.min(stride,groups-i),m=size*n*D;
    const data=freq?new Float32Array(m):features.subarray(i*n*D,i*n*D+m);
    if(freq)for(let t=0;t<size;t++)for(let b=0;b<A;b++){
     const p=(b*T+t+i)*D;data.set(features.subarray(p,p+D),(t*A+b)*D);
    }
    const {y}=await layer.run({...params,x:tensor(data,[size,n,D])});
    const v=y.data;
    if(freq)for(let t=0;t<size;t++)for(let b=0;b<A;b++){
     const p=(t*A+b)*D;features.set(v.subarray(p,p+D),(b*T+t+i)*D);
    }
    else data.set(v);
    y.dispose();progress(.75*(stage+(i+size)/groups)/L);
   }
   if(final)for(let i=0;i<features.length;i+=D){
    let sum=0;for(let j=0;j<D;j++)sum+=features[i+j]**2;
    const scale=1/Math.max(1e-12,Math.sqrt(sum/D));
    for(let j=0;j<D;j++)features[i+j]*=scale*final.data[j];
   }
  }
  let next=cpuWeights('m0');
  for(let b=0;b<A;b++){
   const params=await next;
   if(b+1<A)next=cpuWeights('m'+(b+1));
   const [start,d]=regions[b],x=tensor(features.subarray(b*T*D,(b+1)*T*D),[T,D]);
   for(let h=0;h<outputs;h++){
    const w=sw?{w0:params[h+'w0'],w1:params[h+'w1'],b0:params[h+'b0'],b1:params[h+'b1']}:params;
    const {y}=await mask.run({...w,x}),v=y.data;
    for(let t=0;t<T;t++)for(let j=0,p=(h*T+t)*step+start*4;j<d;j++)masks[p+j]+=v[t*d+j];
    y.dispose();
   }
   progress(.75+.25*(b+1)/A);
  }
  }
  return ()=>dsp.synth(stft,masks,T,len);
 }
 async function infer(input,progress){
  const synth=await dispatch(await analyze(input),progress);
  return synth();
 }
 return {infer,analyze,dispatch,prepare:()=>ready??=init(),release:()=>hostWeights?.clear()};
}
const Kim=RoFormer(),SWModel=RoFormer(true);
