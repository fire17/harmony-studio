// Each range comes from a revision pinned to the original checkpoint, twice
// verified: before interpreting bytes and after packing for the offline cache.
// Do not parse, unpickle or execute the model provider's files.
const checkpoint=(()=>{
 const roots=[
  'https://huggingface.co/lainlives/audio-separator-models/resolve/3b39120409f3c2d50e9cc4c391f4169131e9d643/',
  'https://huggingface.co/Eddycrack864/audio-separator-models/resolve/56fc5c59fe52faeeb3f964067640ce3580b31b09/roformers/'
 ];
 const url=(net,i)=>new URL('engine/cloud/'+net+'/'+i,self.location.href).href;
 const cache=()=>caches.open(ENGINE),pending=new Map(),live=new Map();
 const specs=new Map();
 for(const [net,model] of Object.entries(CHECKPOINTS))model.chunks.forEach((chunk,i)=>{
  const path=url(net,i);
  specs.set(path,{net,chunk,file:model.file,name:net+'-'+i+'.hmc'});
  models['engine/cloud/'+net+'/'+i]=[chunk[5],chunk[4]];
 });
 async function check(data,want){
  const digest=await crypto.subtle.digest('SHA-256',data);
  if(Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('')!==want)throw Error('Checkpoint integrity check failed');
 }
 function convert(net,chunk,raw){
  const [, ,pieces,,,size]=chunk;
  const src=new Uint32Array(raw),out=net==='sw'?new Uint16Array(size/2):new Uint32Array(size/4);
  let dest=0;
  for(const [off,n] of pieces){
   if(net==='kim')out.set(src.subarray(off,off+n),dest);
   else for(let k=0;k<n;k++){
    // These exact instruments have binary16-representable parameters.
    const v=src[off+k],e=(v>>>23)&255,m=v&0x7fffff;
    out[dest+k]=((v>>>16)&32768)|(e>=113?((e-112)<<10)|(m>>>13):e>=103?(0x800000|m)>>>(126-e):0);
   }
   dest+=n;
  }
  return out.buffer;
 }
 const supplemental='https://raw.githubusercontent.com/fire17/harmony-studio/fbb6a366df6264a27409846fedc60912a20fde79/';
 async function decode(key,bytes){
  const {name,net,chunk}=specs.get(key);
  const [,,,size,hash]=DELIVERY.parts[name];
  if(bytes.byteLength!==size)throw Error('Incomplete model download');
  await check(bytes,hash);
  const data=unpackModel(new Uint8Array(bytes),net,chunk[5]);
  await check(data,chunk[4]);
  return data;
 }
 async function receive(key){
  const {net,chunk,file,name}=specs.get(key);
  const root='https://harmony.akeyo.io/';
  const address=DELIVERY.parts[name][0]==='raw'?supplemental+name:root+'models/'+name;
  const abort=new AbortController(),limit=setTimeout(()=>abort.abort(),90000);
  try{
   const compressed=await fetch(address,{signal:abort.signal,credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer'});
   if(compressed.ok)return await decode(key,await compressed.arrayBuffer());
  }catch{/* A missing or damaged part is recoverable from the pinned upstream checkpoint. */}
  finally{clearTimeout(limit);}
  // Source fallback retains the same per-chunk output digest as the compact model.

  const [start,end,,hash,packedHash]=chunk;
  let error;
  for(let attempt=0;attempt<3;attempt++){
   const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),90000);
   try{
    const r=await fetch(roots[attempt%2]+file,{headers:{Range:'bytes='+start+'-'+(end-1)},cache:'no-store',referrerPolicy:'no-referrer',credentials:'omit',signal:controller.signal});
    if(r.status!==206){await r.body?.cancel();throw Error('Checkpoint server returned '+r.status);}
    const raw=await r.arrayBuffer();
    if(raw.byteLength!==end-start)throw Error('Short checkpoint range');
    await check(raw,hash);
    const packed=convert(net,chunk,raw);
    await check(packed,packedHash);
    return packed;
   }catch(e){error=e;}finally{clearTimeout(timer);}
  }
  throw error;
 }
 async function read(key){
  const store=await cache(),hit=await store.match(key);
  if(hit){
   const data=await hit.arrayBuffer();
   try{await check(data,specs.get(key).chunk[4]);return data;}
   catch{await store.delete(key);}
  }
  const data=await receive(key);
  await store.put(key,new Response(data));
  return data;
 }
 function request(key){
  if(!pending.has(key))pending.set(key,read(key).finally(()=>pending.delete(key)));
  return pending.get(key);
 }
 async function prepare(sw){
  const name=sw?'sw':'kim',all=CHECKPOINTS[name].chunks;
  const saved=new Set((await (await cache()).keys()).map(x=>x.url));
  const todo=all.map((_,i)=>url(name,i)).filter(key=>!saved.has(key));
  let done=all.length-todo.length;
  if(!todo.length)return;
  const progress=()=>postMessage({installation:name,done,total:all.length});
  progress();
  async function lane(){
   while(todo.length){await request(todo.shift());done++;progress();}
  }
  await Promise.all(Array.from({length:self.harmonyCompact?3:5},lane));
 }
 async function weights(sw,name,tensor){
  const net=sw?'sw':'kim',fields=CHECKPOINTS[net].groups[name],map={};
  const ids=new Set(Object.values(fields).map(x=>x[0]));
  for(const id of ids){
   const key=url(net,id);
   const data=live.get(key)||await request(key);
   live.delete(key);live.set(key,data);
   if(live.size>(self.harmonyCompact?2:5))live.delete(live.keys().next().value);
   const raw=sw?new Uint16Array(data):new Float32Array(data);
   for(const [label,[which,off,shape]] of Object.entries(fields)){
    if(which!==id)continue;
    const [rows,cols=1]=shape,v=new Float32Array(rows*cols);
    // Block the transpose so the source and destination tiles stay in cache.
    for(let r=0;r<rows;r+=32)for(let c=0;c<cols;c+=32)
     for(let j=c;j<Math.min(c+32,cols);j++)for(let i=r;i<Math.min(r+32,rows);i++){
      const x=raw[off+j*rows+i];v[i*cols+j]=sw?lookup[x]:x;
     }
    map[label]=tensor(v,shape);
   }
  }
  return map;
 }
 async function install(files,notify){
  const chosen=Array.from(files);
  const names=chosen.map(f=>Object.keys(DELIVERY.files).find(n=>DELIVERY.files[n][0]===f.size));
  if(names.some(n=>!n)||new Set(names).size!==names.length)throw Error('Incorrect model file');
  const store=await cache();
  const total=chosen.reduce((n,f)=>n+f.size,0);
  let done=0;
  for(const [key,{name}] of specs){
   const [,file,start,size]=DELIVERY.parts[name],index=names.indexOf(file);
   if(index<0)continue;
   const bytes=await chosen[index].slice(start,start+size).arrayBuffer();
   const data=await decode(key,bytes);
   await store.put(key,new Response(data));
   done+=size;notify(done,total);
  }
  const saved=new Set((await store.keys()).map(r=>r.url));
  return [...specs.keys()].every(k=>saved.has(k));
 }
 return {specs,prepare,request,weights,install};
})();

