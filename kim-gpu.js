// FP32 WebGPU path for the Kim transformer and mask networks. A dispatch
// covers many independent rows. No audio leaves this worker or device.
const KimGPU=(()=>{
 const ceil=Math.ceil;
 const bindings=(...types)=>types.map((type,i)=>'@group(0) @binding('+i+') var<storage,'+(type.startsWith('+')?'read_write':'read')+'> '+String.fromCharCode(97+i)+':array<'+type.replace('+','')+'>;').join('\n');
 const v='vec4f',rw='+vec4f';
 const shared=`
 var<workgroup> tmp:array<f32,128>;
 fn sum(i:u32,x:f32)->f32 {
  tmp[i]=x; workgroupBarrier();
  for(var k=64u;k>0u;k>>=1u){if(i<k){tmp[i]+=tmp[i+k];}workgroupBarrier();}
  let t=tmp[0];workgroupBarrier();return t;
 }`;
 const norm=bindings(v,v,rw)+shared+`
 @compute @workgroup_size(128) fn main(@builtin(workgroup_id) g:vec3u,@builtin(local_invocation_index) i:u32){
  let row=g.x;let index=96u*row+i;
  var x=vec4f(0);if(i<96u){x=a[index];}
  let scale=inverseSqrt(max(1e-24,sum(i,dot(x,x))/384.));
  if(i<96u){
   var dst=row;
   if(p.w!=0u){dst=(row%p.x)*p.y+p.z+row/p.x;}
   c[dst*96u+i]=x*scale*b[i];
  }
 }`;
 // 64x64 output tile. Each thread accumulates an 8x4 tile in registers.
 // Static indexing avoids spilling accumulators on drivers that do not unroll WGSL.
 const unroll=(n,fn)=>Array.from({length:n},(_,j)=>fn(j)).join('\n');
 const gelu=` fn gelu(x:vec4f)->vec4f{
  let y=abs(x)*0.70710678118;let t=1./(1.+0.3275911*y);
  let r=((((1.061405429*t-1.453152027)*t+1.421413741)*t-0.284496736)*t+0.254829592)*t;
  return x*0.5*(1.+sign(x)*(1.-r*exp(-y*y)));
 }
`;
 // Generate an aligned product. Only the final row tile can be partial.
 function tile(K,N,activation,variant=0,L=16,X=16,Y=8,R=8,batch=0){
   const M=R*Y,threads=X*Y,chunk=L/4;
   const countA=M*chunk/threads,countB=X*L/threads;
   if(!Number.isInteger(countA)||!Number.isInteger(countB)||N%(4*X)||K%L)throw Error('invalid alignment');
   const offset=(r,j)=>variant===1?`(l.y*${R*chunk}u+${r*chunk+(j>>2)}u)`:`(l.y*${chunk}u+${r*Y*chunk+(j>>2)}u)`;
   return bindings(v,v,rw,v)+gelu+`
 var<workgroup> ax:array<vec4f,${M*chunk}>;
 var<workgroup> bx:array<vec4f,${L*X}>;
 @compute @workgroup_size(${X},${Y}) fn main(@builtin(workgroup_id) g:vec3u,@builtin(local_invocation_id) l:vec3u,@builtin(local_invocation_index) i:u32){
   let row=g.y*${M}u;let col=g.x*${X}u+l.x;
   var acc:array<vec4f,${R}>;
   for(var k=0u;k<${K}u;k+=${L}u){
     ${unroll(countA,u=>`{
       let t=i+${u*threads}u;
       let ar=row+t/${chunk}u;
       var x=vec4f(0);
       if(ar<p.x){x=a[${batch===2?'(ar+g.z*p.x)':'ar'}*${K/4}u+k/4u+t%${chunk}u];}
       ax[t]=x;
     }`)}
     ${unroll(countB,u=>`bx[i+${u*threads}u]=b[(k+l.y+${u*Y}u${batch?'+g.z*'+K+'u':''})*${N/4}u+col];`)}
     workgroupBarrier();
     ${unroll(chunk,j=>`{
       ${unroll(4,k=>`let t${k}=bx[${X*(4*j+k)}u+l.x];`)}
       ${unroll(R,r=>`{
        let s=ax[${offset(r,j*4)}];
        ${unroll(4,k=>`acc[${r}]=fma(vec4f(s[${k}]),t${k},acc[${r}]);`)}
       }`)}
     }`)}
     workgroupBarrier();
   }
   ${unroll(R,r=>`{
    let m=row+${variant===1?'l.y*'+R+'u+'+r+'u':'l.y+'+(r*Y)+'u'};
    if(m<p.x){
     var z=acc[${r}];
     if(p.w>0u){z+=d[${batch?'g.z*'+(N/4)+'u+':''}col];}
     ${activation===2?'z=tanh(z);':activation===3?'z=gelu(z);':''}
     c[${batch?'(g.z*p.x+m)':'m'}*${N/4}u+col]=z;
    }
   }`)}
 }`;
 }
 const mm=bindings(v,v,rw,v)+`
 var<workgroup> ax:array<vec4f,256>;
 var<workgroup> bx:array<vec4f,256>;
${gelu}
 @compute @workgroup_size(16,8) fn main(@builtin(workgroup_id) g:vec3u,@builtin(local_invocation_id) l:vec3u,@builtin(local_invocation_index) i:u32){
  let M=p.x;let K=p.y;let N=p.z;
  let row=g.y*64u;let col=g.x*16u+l.x;
  var y:array<vec4f,8>;
  for(var k=0u;k<K;k+=16u){
   ${unroll(2,u=>`{
    let at=i+${u*128}u;
    let ar=row+at/4u;let ak=k/4u+at%4u;
    var x=vec4f(0);var w=vec4f(0);
    if(ar<M&&ak<K/4u){x=a[(g.z*M+ar)*(K/4u)+ak];}
    let kw=k+at/16u;
    if(col<N/4u&&kw<K){w=b[(g.z*K+kw)*(N/4u)+col];}
    ax[at]=x;bx[at]=w;
   }`)}
   workgroupBarrier();
   ${unroll(16,j=>`{
    let t=bx[${j*16}u+l.x];
    ${unroll(8,r=>`y[${r}]=fma(vec4f(ax[l.y*4u+${r*32+(j>>2)}u][${j%4}]),t,y[${r}]);`)}
   }`)}
   workgroupBarrier();
  }
  ${unroll(8,r=>`{
   let m=row+l.y+${r*8}u;
   if(m<M&&col<N/4u){
    let o=(g.z*M+m)*(N/4u)+col;
    var z=y[${r}];
    if(p.w>0u){z+=d[g.z*(N/4u)+col];}
    if(p.w==2u){z=tanh(z);}
    if(p.w==3u){z=gelu(z);}
    c[o]=z;
   }
  }`)}
 }`;
 // Each head is 64 channels wide. Compile both attention products for
 // each padded time length, plus the 64-token frequency attention case.
 function attention(M,K,N){
  const steps=Math.ceil(K/16);
  return bindings(v,v,rw)+`
   var<workgroup> ax:array<vec4f,256>;
   var<workgroup> bx:array<vec4f,256>;
   @compute @workgroup_size(16,8) fn main(@builtin(workgroup_id) g:vec3u,@builtin(local_invocation_id) l:vec3u,@builtin(local_invocation_index) i:u32){
    let row=g.y*64u;let col=g.x*16u+l.x;
    var y:array<vec4f,8>;
    for(var k=0u;k<${steps*16}u;k+=16u){
     ${unroll(2,u=>`{
      let at=i+${128*u}u;let m=row+at/4u;let p=k/4u+at%4u;
      var x=vec4f(0);var w=vec4f(0);
      if(m<${M}u&&p<${K/4}u){x=a[(g.z*${M}u+m)*${K/4}u+p];}
      let j=k+at/16u;
      if(col<${N/4}u&&j<${K}u){w=b[(g.z*${K}u+j)*${N/4}u+col];}
      ax[at]=x;bx[at]=w;
     }`)}
     workgroupBarrier();
     ${unroll(4,j=>`{
       ${unroll(4,k=>`let w${k}=bx[${(4*j+k)*16}u+l.x];`)}
       ${unroll(8,r=>`{
        let x=ax[l.y*4u+${r*32+j}u];
        ${unroll(4,k=>`y[${r}]=fma(vec4f(x[${k}]),w${k},y[${r}]);`)}
       }`)}
     }`)}
     workgroupBarrier();
    }
    ${unroll(8,r=>`{
     let m=row+l.y+${r*8}u;
     if(m<${M}u&&col<${N/4}u){c[(g.z*${M}u+m)*${N/4}u+col]=y[${r}];}
    }`)}
   }`;
 }
 const rotary=bindings(v,v,v,rw,'+f32',rw)+`
 @compute @workgroup_size(128) fn main(@builtin(global_invocation_id) g:vec3u){
  let row=g.x/128u;let head=g.x%128u/16u;let j=g.x%16u;
  let t=row%p.x;let h=row/p.x*8u+head;
  let src=row*384u+head*16u+j;
  let rot=t*16u+j;let cosx=b[rot];let sinx=c[rot];
  let q=a[src];let k=a[src+128u];let kv=k*cosx+k.yxwz*sinx;
  let dst=(h*p.y+t)*16u+j;
  d[dst]=(q*cosx+q.yxwz*sinx)*0.125;
  for(var r=0u;r<4u;r++){e[(h*64u+j*4u+r)*p.y+t]=kv[r];}
  f[dst]=a[src+256u];
 }`;
 const soft=bindings('+f32')+shared+`
 @compute @workgroup_size(128) fn main(@builtin(workgroup_id) g:vec3u,@builtin(local_invocation_index) i:u32){
  let base=(g.y*p.y+g.x)*p.y;
  var mx=-1e30;
  // 1104 padded positions, at most nine values per invocation.
  var v:array<f32,9>;
  ${unroll(9,j=>`{
   let pos=i+${j*128}u;
   if(pos<p.x){v[${j}]=a[base+pos];mx=max(mx,v[${j}]);}
  }`)}
  tmp[i]=mx;workgroupBarrier();
  for(var k=64u;k>0u;k>>=1u){if(i<k){tmp[i]=max(tmp[i],tmp[i+k]);}workgroupBarrier();}
  let m=tmp[0];workgroupBarrier();
  var s=0.;
  ${unroll(9,j=>`if(i+${j*128}u<p.x){let z=exp(v[${j}]-m);v[${j}]=z;s+=z;}`)}
  let inv=1./sum(i,s);
  ${unroll(9,j=>`if(i+${j*128}u<p.y){a[base+i+${j*128}u]=v[${j}]*inv;}`)}
 }`;
 const gate=bindings(v,'f32',rw)+`
 @compute @workgroup_size(128) fn main(@builtin(global_invocation_id) g:vec3u){
  let row=g.x/128u;let h=g.x%128u/16u;
  let at=((row/p.x*8u+h)*p.y+row%p.x)*16u+g.x%16u;
  c[g.x]=a[at]/(1.+exp(-b[row*8u+h]));
 }`;
 const residual=bindings(v,rw)+`
 @compute @workgroup_size(96) fn main(@builtin(global_invocation_id) i:vec3u){b[i.x]+=a[i.x];}`;
 const glu=bindings(v,rw)+`
 @compute @workgroup_size(64) fn main(@builtin(global_invocation_id) i:vec3u){
  if(i.x>=p.x*p.y){return;}
  let at=(i.y*p.x+i.x/p.y)*2u*p.y+i.x%p.y;
  // SW bands are disjoint. Write straight into the decoder layout.
  let dst=select(i.x,(i.x/p.y)*p.w+i.x%p.y,p.w>0u);
  b[p.z+i.y*p.w*p.x+dst]=a[at]/(1.+exp(-a[at+p.y]));
 }`;
// Read the source activation in place. The skip connection updates the
// same span before the feed-forward projection. Only its output transposes.
function addressed(code,D){
 const stride=D/4;
 return code
  .replace('let row=g.x;', 'let row=g.x;let pos=(row+p.z*p.x)*'+stride+'u+i;')
  .replaceAll('a[index]','a[pos]');
}
// Preserve the original reduction order, including a storage boundary
// before the first two additions. The last five steps fit in one subgroup.
function exchange(code){
 const begin=code.indexOf('  for(var k=64u;');
 const end=code.indexOf('return t;',begin)+9;
 return 'enable subgroups;\n'+(code.slice(0,begin)+`
  if(i<64u){tmp[i]+=tmp[i+64u];}
  workgroupBarrier();
  if(i<32u){tmp[i]+=tmp[i+32u];}
  workgroupBarrier();
  var r=tmp[i%32u];
  ${unroll(5,j=>`r=r+subgroupShuffleXor(r,${16>>j}u);`)}
  return subgroupBroadcast(r,0u);`+code.slice(end))
 .replace('@builtin(local_invocation_index) i:u32){','@builtin(subgroup_invocation_id) lane:u32,@builtin(subgroup_id) group:u32){let i=group*32u+lane;');
}
// Write gated values directly in frame order, avoiding an intermediate
// 512-wide buffer and a separate pass over it for every attention head.
function valueGate(M,K){
 return attention(M,K,64)
  .replace(bindings(v,v,rw),bindings(v,v,rw,'f32'))
  .replaceAll(`if(m<${M}u&&col<16u){c[(g.z*${M}u+m)*16u+col]=y[`,`if(m<p.x&&col<16u){
    let dest=((g.z>>3u)*p.x+m)*8u+(g.z&7u);
    c[dest*16u+col]=y[`)
  .replace(/(c\[dest\*16u\+col\]=y\[\d+\]);/g,'$1/(1.+exp(-d[dest]));');
}

// Multiple four-column output vectors per thread. Cooperatively load both
// operands once per K stripe. FMAs stay in original ascending K order.
function block(K,N,fn,R,X,Y,L,W,layout=0){
 const A=L/4,C=X*W,M=R*Y,G=X*Y;
 if(K%L||N%(4*C)||(M*A)%G||(L*C)%G)throw Error('tile shape');
 const row=r=>layout?'l.y*'+R+'u+'+r+'u':'l.y+'+(Y*r)+'u';
 return bindings(v,v,rw,v)+gelu+`
 var<workgroup> aa:array<vec4f,${M*A}>;
 var<workgroup> bb:array<vec4f,${C*L}>;
 @compute @workgroup_size(${X},${Y}) fn main(@builtin(workgroup_id) g:vec3u,@builtin(local_invocation_id) l:vec3u,@builtin(local_invocation_index) i:u32){
  let m=g.y*${M}u;let n=g.x*${C}u;
  var y:array<vec4f,${R*W}>;
  for(var k=0u;k<${K}u;k+=${L}u){
   ${unroll(M*A/G,j=>`{
    let idx=i+${j*G}u;
    let rr=m+idx/${A}u;
    var x=vec4f(0);
    if(rr<p.x){x=a[rr*${K/4}u+k/4u+idx%${A}u];}
    aa[idx]=x;
   }`)}
   ${unroll(L*C/G,j=>`{
    let idx=i+${j*G}u;
    bb[idx]=b[(k+idx/${C}u)*${N/4}u+n+idx%${C}u];
   }`)}
   workgroupBarrier();
   ${unroll(A,j=>`{
     ${unroll(R,r=>`let x${r}=aa[(${row(r)})*${A}u+${j}u];`)}
     ${unroll(4,u=>unroll(W,w=>`{
       let v=bb[${(4*j+u)*C+w*X}u+l.x];
       ${unroll(R,r=>`y[${r*W+w}]=fma(vec4f(x${r}[${u}]),v,y[${r*W+w}]);`)}
     }`))}
   }`)}
   workgroupBarrier();
  }
  ${unroll(R,r=>`{
   let rr=m+${row(r)};
   if(rr<p.x){
    ${unroll(W,w=>`{
     let cc=n+l.x+${X*w}u;
     var z=y[${r*W+w}];if(p.w>0u){z+=d[cc];}
     ${fn===3?'z=gelu(z);':fn===2?'z=tanh(z);':''}
     c[rr*${N/4}u+cc]=z;
    }`)}
   }
  }`)}
 }`;
}

 async function create(sw,reference=false){
  const D=sw?256:384,A=sw?62:60,L=sw?24:12,F=4*D;
  if(!navigator.gpu)return;
  const adapter=await navigator.gpu.requestAdapter({powerPreference:'high-performance'});
  if(!adapter||adapter.info?.isFallbackAdapter)return;
  const subgroup=!reference&&adapter.features.has('subgroups')&&adapter.info?.subgroupMinSize===32&&adapter.info?.subgroupMaxSize===32&&navigator.gpu.wgslLanguageFeatures?.has('subgroup_id');
  const device=await adapter.requestDevice({requiredFeatures:subgroup?['subgroups']:[]}),q=device.queue;
  const direct=!reference;
  let lost=false;device.lost.then(()=>{lost=true;});
  const pipelines={};
  const shaders={mm,rotary,norm,soft,residual,gate,glu};
  // Full windows get specialized attention shaders. Short windows and
  // variable-width final bands retain the dynamic kernel.
  const product=(k,n,fn)=>'product_'+k+'_'+n+'_'+fn;
  for(const [k,n,fn] of [[D,1536,0],[512,D,0],[D,F,3],[F,D,1],[D,F,2],...(!sw?[[F,F,2]]:[])]){
   shaders[product(k,n,fn)]=tile(k,n,fn,n===1024||n===256||k===384?1:0);
  }
  // A gate projects to eight lanes. A 64-wide product used to execute
  // seven discarded lanes for each useful one. Do the same FMAs in order.
  shaders.narrow=tile(D,8,1,0,16,2,16,4);
  if(sw){
   // All six heads read the same input. A depth dispatch selects a
   // distinct set of weights and a distinct output plane per head.
   shaders.sixIn=tile(D,F,2,1,16,16,8,8,1);
   for(const n of [16,32,96])shaders['six'+n]=tile(F,n,1,0,16,n===16?4:8,16,4,2);
  }
  const full=sw?808:1104;
  shaders.temporalQK=attention(full,64,full);
  shaders.temporalV=attention(full,full,64);
  shaders.spectral=attention(64,64,64);
  if(sw){
   shaders.norm=norm.replaceAll('96u','64u').replace('/384.','/256.').replace('x*scale*b[i]','select(x*scale*b[i],x,p.w==2u)');
   shaders.residual=residual.replace('size(96)','size(64)');
  }
  shaders.addNorm=shaders.norm
    .replace('var<storage,read> a:', 'var<storage,read_write> a:')
    .replace('x=a[index];','x=a[index]+d[index];a[index]=x;');
  shaders.addNorm='@group(0) @binding(3) var<storage,read> d:array<vec4f>;\n'+shaders.addNorm;
  if(direct){
   for(const k of ['norm','addNorm'])shaders[k]=addressed(shaders[k],D);
   if(subgroup)for(const k of ['norm','addNorm','soft'])shaders[k]=exchange(shaders[k]);
  }
  if(!reference){
   shaders.valueGate=valueGate(full,full);
   shaders.frequencyGate=valueGate(64,64);
  }
  await Promise.all(Object.entries(shaders).map(async([name,code])=>{
   const prefix=code.startsWith('enable subgroups;')?'enable subgroups;\n':'';
   const module=device.createShaderModule({label:name,code:prefix+'@group(0) @binding(7) var<uniform> p:vec4u;\n'+code.replace(prefix,'')});
   pipelines[name]=await device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'main'}});
  }));
  const U=GPUBufferUsage;
  const buf=(size,usage=U.STORAGE|U.COPY_SRC|U.COPY_DST)=>device.createBuffer({size,usage});
  const scratch=new Map();
  function get(key,n){
   let v=scratch.get(key);
   if(!v||v.size<n*4){v?.destroy();v=buf(n*4);scratch.set(key,v);}
   return v;
  }
  function put(key,data){const v=get(key,data.length);q.writeBuffer(v,0,data);return v;}
  // High-memory adapters keep weights in device memory for this song only.
  const mobile=self.harmonyCompact||/Android|iPhone|iPad/i.test(navigator.userAgent)||navigator.maxTouchPoints>1;
  const cache=!mobile&&(navigator.deviceMemory??(navigator.hardwareConcurrency>=8?8:4))>=8?new Map():null;
  // Stream two shards ahead even on smaller adapters. Keeping just the
  // transformer resident cuts repeat uploads without retaining all decoders.
  const retained=cache||new Map();
  const remember=name=>!!cache||((navigator.deviceMemory||0)>=4&&name[0]==='t');
  // Read at most two shards ahead during cold start. No second copy of
  // resident weights is retained once its upload has been submitted.
  const prefetched=new Map();
  function prefetch(name,weights){
   if(!retained.has(name)&&!prefetched.has(name)){
    prefetched.set(name,weights(name).then(value=>({value}),error=>({error})));
   }
  }
  async function upload(name,weights){
   if(retained.has(name))return retained.get(name);
   const future=prefetched.get(name);prefetched.delete(name);
   const loaded=future?await future:{value:await weights(name)};
   if(loaded.error)throw loaded.error;
   const map=loaded.value;
   const buffers={},prefix=remember(name)?name:'weight';
   if(sw&&name[0]==='m'){
    for(const field of ['w0','w1','b0','b1']){
     const length=map['0'+field].data.length;
     const target=buffers[field]=get(prefix+field,6*length);
     for(let h=0;h<6;h++){
      const data=map[h+field].data;
      if(data.length!==length)throw Error('Inconsistent mask dimensions');
      q.writeBuffer(target,4*h*length,data);
     }
    }
   }else for(const [k,v] of Object.entries(map))buffers[k]=put(prefix+k,v.data);
   if(remember(name))retained.set(name,buffers);return buffers;
  }
  // Reuse small immutable uniforms across the whole network. Writing to a
  // bound buffer before every dispatch forced the queue to serialize uploads.
  const parameters=new Map();
  let encoder,pass;
  function run(name,buffers,args,x,y=1,z=1){
   const pipeline=pipelines[name],entries=buffers.map((buffer,binding)=>({binding,resource:{buffer}}));
   if(args){
    const key=args.join('/');
    let params=parameters.get(key);
    if(!params){
     params=buf(16,U.UNIFORM|U.COPY_DST);
     q.writeBuffer(params,0,new Uint32Array(args));parameters.set(key,params);
    }
    entries.push({binding:7,resource:{buffer:params}});
   }
   pass.setPipeline(pipeline);pass.setBindGroup(0,device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries}));
   pass.dispatchWorkgroups(x,y,z);
  }
  function send(){pass.end();q.submit([encoder.finish()]);}
  const zero=get('unused',4);
  function mat(x,w,out,m,k,n,bias=zero,fn=0,batches=1){
   if(batches>1&&(m===64||m===full)){
    const name=m===64?'spectral':k===64?'temporalQK':'temporalV';
    run(name,[x,w,out],null,ceil(n/64),ceil(m/64),batches);
    return;
   }
   if(n===8&&k===D&&fn===1&&batches===1){
    run('narrow',[x,w,out,bias],[m,k,n,fn],1,ceil(m/64));return;
   }
   const id=product(k,n,fn),config=layouts.get(id);
   if(config&&batches===1){
    run(config[0],[x,w,out,bias],[m,k,n,fn],ceil(n/config[1]),ceil(m/config[2]));return;
   }
   run(batches===1&&pipelines[id]?id:'mm',[x,w,out,bias],[m,k,n,fn],ceil(n/64),ceil(m/64),batches);
  }
  async function read(buffer,n){
   const stage=buf(n*4,U.MAP_READ|U.COPY_DST),enc=device.createCommandEncoder();
   try{
    enc.copyBufferToBuffer(buffer,0,stage,0,n*4);q.submit([enc.finish()]);
    await stage.mapAsync(GPUMapMode.READ);
    return new Float32Array(stage.getMappedRange().slice(0));
   }finally{stage.destroy();}
  }
  // Tune a representative partial tile. Only time and size change between
  // candidates. Verify the entire output for each eligible layout.
  const layouts=new Map();
  let calibrated=false;
  async function calibrate(){
   const cases=[[D,1536,0],[D,F,3],[F,D,1],[512,D,0],...(!sw?[[F,F,2]]:[])];
   const m=sw?1589:1089;
   const values=new Float32Array(Math.max(1536*m,1536*1536));
   let seed=23;
   for(let i=0;i<values.length;i++){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    values[i]=(seed/4294967296-.5)*.125;
   }
   const a=put('trial',values),b=put('trialW',values),out=get('trialOut',m*1536);
   try{
    for(const [k,n,fn] of cases){
     const id=product(k,n,fn),count=m*n;
     const way=n===1024||n===256||k===384?1:0;
     const variants=[
      [id,64,64],
      [id+'r',64,64,tile(k,n,fn,1-way)],
      [id+'w',128,32,tile(k,n,fn,0,16,32,4)],
      [id+'k',64,64,tile(k,n,fn,0,32)],
      [id+'m',64,32,block(k,n,fn,4,8,8,16,2)]
     ];
     await Promise.all(variants.slice(1).map(async ([key,,,code])=>{
      const module=device.createShaderModule({code:'@group(0) @binding(7) var<uniform> p:vec4u;\n'+code});
      pipelines[key]=await device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'main'}});
     }));
     async function trial([key,x,y],reps){
      const start=performance.now();
      encoder=device.createCommandEncoder();pass=encoder.beginComputePass();
      for(let i=0;i<reps;i++)run(key,[a,b,out,b],[m,k,n,fn],ceil(n/x),ceil(m/y));
      send();await q.onSubmittedWorkDone();
      return performance.now()-start;
     }
     const accepted=[];
     let referenceBits;
     for(const shape of variants){
      encoder=device.createCommandEncoder();encoder.clearBuffer(out);q.submit([encoder.finish()]);
      await trial(shape,1);
      const bits=new Uint32Array((await read(out,count)).buffer);
      if(!referenceBits)referenceBits=bits;
      let i=0;while(i<count&&referenceBits[i]===bits[i])i++;
      if(i===count)accepted.push(shape);
     }
     const times=accepted.map(()=>[]);
     for(let passNumber=0;passNumber<3;passNumber++){
      for(let j=0;j<accepted.length;j++){
       const i=(j+passNumber*2)%accepted.length;
       times[i].push(await trial(accepted[i],4));
      }
     }
     const med=times.map(t=>t.sort((a,b)=>a-b)[1]);
     let best=0;
     for(let i=1;i<med.length;i++)if(med[i]<med[best]&&med[i]<med[0]*.94)best=i;
     if(best)layouts.set(id,accepted[best].slice(0,3));
    }
   }finally{
    for(const key of ['trial','trialW','trialOut']){scratch.get(key)?.destroy();scratch.delete(key);}
   }
  }
  const runModel=async (features,T,angles,regions,weights,progress)=>{
   if(lost)throw Error('GPU unavailable');
   device.pushErrorScope('validation');device.pushErrorScope('out-of-memory');
   if(!reference&&!calibrated&&self.harmonyLongJob&&cache){
    calibrated=true;await calibrate();
   }
   const rows=T*A;
   let src=put('src',features),dst=get('dst',features.length);
   const rot=angles.map(({cos,sin},i)=>[put('cos'+i,cos.data),put('sin'+i,sin.data)]);
   const resident=cache?.has('m'+(A-1));
   let next=upload('t0',weights);
   prefetch('t1',weights);
   for(let stage=0;stage<L;stage++){
    const n=stage%2?A:T,groups=rows/n,s=ceil(n/8)*8;
    const budget=cache?Math.min(8704/n,3.9e6/(s*s)):Math.min(4608/n,2.5e6/(s*s));
    const stride=Math.min(groups,Math.max(1,Math.floor(budget)));
    const w=await next;
    prefetch(stage+2<L?'t'+(stage+2):'m'+(stage+2-L),weights);

    const m=stride*n,z=stride*s;
    const x=direct?null:get('x',m*D),u=get('u',m*D),t=get('large',m*1536),o=get('o',m*D),g=get('g',m*8);
    const Q=get('q',z*512),K=get('k',z*512),V=get('v',z*512),scores=get('a',z*s*8),B=(!reference&&(s===64||s===full))?null:get('b',z*512),G=get('gated',m*512);
    encoder=device.createCommandEncoder();
    if(direct)pass=encoder.beginComputePass();
    for(let j=0;j<groups;j+=stride){
     const batch=Math.min(stride,groups-j),count=batch*n;
     if(!direct){
      encoder.copyBufferToBuffer(src,j*n*D*4,x,0,count*D*4);pass=encoder.beginComputePass();
     }
     const working=direct?src:x,offset=direct?[n,groups,j,0]:[0,0,0,0];
     run('norm',[working,w.gamma,u],offset,count);
     mat(u,w.qkv,t,count,D,1536);mat(u,w.wg,g,count,D,8,w.bg,1);
     run('rotary',[t,...rot[stage%2],Q,K,V],[n,s],count);
     mat(Q,K,scores,s,64,s,zero,0,batch*8);
     run('soft',[scores],[n,s],n,batch*8);
     if(!reference&&(s===64||s===full)){
      run(s===64?'frequencyGate':'valueGate',[scores,V,G,g],[n,s],1,ceil(s/64),batch*8);
     }else{
      mat(scores,V,B,s,s,64,zero,0,batch*8);
      run('gate',[B,g,G],[n,s],count);
     }
     mat(G,w.wo,o,count,512,D);
     run('addNorm',[working,w.gn,u,o],offset,count);
     mat(u,w.w1,t,count,D,F,w.b1,3);
     mat(t,w.w2,o,count,F,D,w.b2,1);
     run('addNorm',[working,w.final||w.gamma,dst,o],[n,groups,j,w.final?1:2],count);
     if(!direct)pass.end();
    }
    if(direct)pass.end();
    q.submit([encoder.finish()]);
    next=upload(stage===L-1?'m0':'t'+(stage+1),weights);
    [src,dst]=[dst,src];
    if(!resident&&stage%2)await q.onSubmittedWorkDone();
    progress(.75*(stage+1)/L);
   }
   const total=(sw?6:1)*regions.reduce((s,[,d])=>s+d*T,0),out=get('masks',total);
   const xx=get('x',T*D),yy=get('large',(sw?6*F:1536)*T),zz=get('mask2',(sw?6*1032:1536)*T);
   let off=0;
   for(let i=0;i<A;i++){
    const d=regions[i][1],w=await next;

    if(i+2<A)prefetch('m'+(i+2),weights);
    encoder=device.createCommandEncoder();encoder.copyBufferToBuffer(src,i*T*D*4,xx,0,T*D*4);pass=encoder.beginComputePass();
    if(sw){
     const n=d*2;
     run('sixIn',[xx,w.w0,yy,w.b0],[T,D,F,2],ceil(F/64),ceil(T/64),6);
     const kernel=pipelines['six'+n]?'six'+n:'mm';
     const width=kernel==='mm'?64:n===16?16:32;
     run(kernel,[yy,w.w1,zz,w.b1],[T,F,n,1],ceil(n/width),ceil(T/64),6);
     run('glu',[zz,out],[T,d/4,regions[i][0],1025],ceil(T*d/256),6);
    }else{
     mat(xx,w.w0,yy,T,D,F,w.b0,2);
     mat(yy,w.w1,zz,T,F,F,w.b1,2);
     mat(zz,w.w2,yy,T,F,d*2,w.b2,1);
     run('glu',[yy,out],[T,d/4,off/4,0],ceil(T*d/256));
     off+=T*d;
    }
    send();
    if(i<A-1)next=upload('m'+(i+1),weights);
    if(!resident&&i%8===7)await q.onSubmittedWorkDone();
    progress(.75+.25*(i+1)/A);
   }
   const masks=await read(out,total);
   const memory=await device.popErrorScope(),err=await device.popErrorScope();
   if(lost||memory||err)throw Error(memory?.message||err?.message||'Invalid GPU output');
   for(let i=0;i<masks.length;i++)if(!Number.isFinite(masks[i]))throw Error('Non-finite GPU output');
   return masks;
  };
  runModel.release=()=>device.destroy();
  return runModel;
 }
 const devices=[];
 return {init:(sw=false)=>devices[+sw]??=create(sw).catch(e=>{console.warn('Conservative WebGPU layout',String(e));return create(sw,true);}).catch(e=>{console.warn('WebGPU init',String(e));return null;}),
 release:async sw=>{const model=await devices[+sw];model?.release();devices[+sw]=null;},
 disable:(sw=false)=>{devices[+sw]?.then(m=>m?.release());devices[+sw]=Promise.resolve(null);}};
})();
