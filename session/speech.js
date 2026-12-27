// Only the voice track is processed. Model data comes from a pinned revision.
// Run outside the player so pausing and editing still work during transcription.
import {pipeline,env} from './vendor/transformers.js';
const base='https://huggingface.co/onnx-community/whisper-base/resolve/';
const version='27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c';
const hashes={'encoder_model_quantized.onnx':'5862993336bf33acd23736071aae2b32261d3b1b2f37780194460d4ef974dd46','decoder_model_merged_quantized.onnx':'fa3ef9902734ce5ae6f9ef2bdb2ba9a6c4b5785b09f4f420ce036573dc9d090b'};
const get=self.fetch.bind(self);
env.allowLocalModels=false;
env.useBrowserCache=false;
env.backends.onnx.wasm.wasmPaths=new URL('../engine/',location.href).href;
env.backends.onnx.wasm.numThreads=1;
env.backends.onnx.wasm.proxy=false;
self.fetch=async(resource,opts)=>{
 const url=String(resource?.url||resource);
 if(!url.startsWith('https://huggingface.co/'))return get(resource,opts);
 if(!url.startsWith(base+version+'/'))throw Error('Unexpected speech model');
 const file=url.split('/').pop(),hash=hashes[file];
 if(!hash&&!file.endsWith('.json'))throw Error('Unexpected speech file '+file);
 const storage=await caches.open('harmony-transcription-v1');
 const cached=await storage.match(url);if(cached)return cached;
 const r=await get(url,{credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer'});
 if(!r.ok)return r;
 const bytes=await r.arrayBuffer();
 if(hash){
  const digest=await crypto.subtle.digest('SHA-256',bytes);
  if(Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('')!==hash)throw Error('Speech model integrity check failed');
 }
 const result=new Response(bytes,{headers:{'content-type':hash?'application/octet-stream':'application/json','content-length':String(bytes.byteLength)}});
 try{await storage.put(url,result.clone());}catch{}
 return result;
};
self.onmessage=async({data:{samples,language='en'}})=>{
 try{
  const asr=await pipeline('automatic-speech-recognition','onnx-community/whisper-base',{revision:version,device:'wasm',dtype:'q8'});
  postMessage({stage:'running'});
  const result=await asr(samples,{language,task:'transcribe',return_timestamps:true,chunk_length_s:30,stride_length_s:4,callback_function:()=>postMessage({stage:'chunk'})});
  const chunks=result.chunks?.length?result.chunks:[{text:result.text,timestamp:[0]}];
  const lines=[];
  for(const part of chunks){
   const text=part.text.trim().replace(/\s+/gu,' ');
   if(!text||/^\[(?:music|instrumental|silence)\]$/i.test(text))continue;
   const start=Math.max(0,Math.round((part.timestamp?.[0]||0)*100));
   if(start>=samples.length/160)continue;
   const seconds=((start%6000)/100).toFixed(2).padStart(5,'0');
   lines.push('['+String(Math.floor(start/6000)).padStart(2,'0')+':'+seconds+'] '+text);
  }
  postMessage({text:lines.join('\n')});
 }catch(e){postMessage({error:e.message});}
};
