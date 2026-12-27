importScripts('engine-index.js','layout.js','delivery.js','codec.js','remote.js');
const VERSION='harmony-browser-v290-r1';
const shell=['engine-index.js','layout.js','delivery.js','codec.js','remote.js','./','index.html','platform.js','icon.svg','icon192.png','icon512.png','apple.png','manifest.webmanifest','app.js','quick.js','ui.js','audio.js','original.js','mixer.js','library.js','worker.js','studio-worker.js','kim-gpu.js','kim.js','style.css',
 ...['models','onnxruntime','onnxruntime-notices'].map(x=>'licenses/'+x+'.txt')];
shell.push('model-import.js','licenses/model-pack.txt');
shell.push("session/speech.js" ,"session/vendor/speech-runtime.js","session/vendor/transformers.js","session/vendor/transformers-LICENSE.txt");
shell.push("session/archive.js",...["session/LICENSES.txt", "session/analyse.js", "session/app.js", "session/clean.js", "session/connect.js", "session/fx-worklet.js", "session/pitch.js", "session/player.html", "session/practice-pitch.js", "session/practice-worklet.js", "session/rec-worklet.js", "session/store.js", "session/stretch-worklet.js", "session/style.css", "session/vendor/ogg-opus-decoder.min.js", "session/voice.js", "session/web-bridge.js"]);

shell.push('preview.js','preview/runtime.js','preview/model.bin','preview/net.wasm','preview/worker.js');
const root=self.registration.scope,absolute=x=>new URL(x,root).href;
const assets=new Set(shell.map(absolute));
const index=new Map(Object.entries(models).map(([name,meta])=>[absolute(name),meta]));
const total=Object.values(models).reduce((n,[size])=>n+size,0);
const inflight=new Map();
async function tell(data){
 for(const c of await clients.matchAll({includeUncontrolled:true}))c.postMessage(data);
}
self.addEventListener('install',e=>e.waitUntil((async()=>{
 const c=await caches.open(VERSION);await c.addAll(shell);await self.skipWaiting();
})()));
self.addEventListener('activate',e=>e.waitUntil((async()=>{
 await clients.claim();
 for(const k of await caches.keys())if(k.startsWith('harmony-browser-v')&&k!==VERSION)await caches.delete(k);
})()));
// Keep one copy on disk. A live job can share an in-flight offline download.
async function load(url){
 if(checkpoint.specs.has(url))return new Response(await checkpoint.request(url));
 const store=await caches.open(ENGINE),hit=await store.match(url);
 if(hit)return hit;
 const [size,expected]=index.get(url);
 const res=await fetch(url,{cache:'no-store'});
 if(!res.ok)throw Error('Model unavailable');
 const bytes=await res.arrayBuffer();
 const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
 if(bytes.byteLength!==size||hash!==expected)throw Error('Model integrity check failed');
 const response=new Response(bytes,{headers:{'Content-Type':res.headers.get('Content-Type')||'application/octet-stream'}});
 try{await store.put(url,response.clone());}catch{await tell('incomplete');}
 return response;
}
function get(url){
 if(!inflight.has(url))inflight.set(url,load(url).finally(()=>inflight.delete(url)));
 return inflight.get(url).then(r=>r.clone());
}
async function inventory(){
 const c=await caches.open(ENGINE);
 const saved=new Set((await c.keys()).map(req=>req.url));
 const todo=[...index.keys()].filter(x=>!saved.has(x));
 const bytes=total-todo.reduce((v,url)=>v+index.get(url)[0],0);
 await tell({type:'storage',bytes,total});
 if(!todo.length)await tell('offline');
 return {todo,bytes};
}
let preparing;
async function prepare(){
 let {todo,bytes}=await inventory();
 if(!todo.length)return;
 async function lane(){
  while(todo.length){
   const url=todo.shift();
   const res=await get(url);
   res.body?.cancel().catch(()=>{});
   bytes+=index.get(url)[0];
   if(!(todo.length%4))await tell({type:'loading',bytes,total});
  }
 }
 await Promise.all([lane(),lane(),lane()]);
 if((await inventory()).todo.length)throw Error('Incomplete installation');
}
self.addEventListener('message',e=>{
 if(e.data==='inventory')e.waitUntil(inventory());
 if(e.data==='prepare')e.waitUntil(preparing??=prepare().catch(()=>tell('incomplete')).finally(()=>preparing=null));
});
self.addEventListener('fetch',e=>{
 if(e.request.method!=='GET')return;
 const url=new URL(e.request.url);
 if(index.has(url.href)){
  // ORT loads the same .mjs as an ES module and as a thread worker.
  // A cached worker needs the document's isolation policy on its response.
  e.respondWith(get(url.href).then(r=>{
   if(!url.pathname.endsWith('.mjs')&&!url.pathname.endsWith('.js'))return r;
   const headers=new Headers(r.headers);
   headers.set('Content-Type','text/javascript');
   headers.set('Cross-Origin-Opener-Policy','same-origin');
   headers.set('Cross-Origin-Embedder-Policy','require-corp');
   headers.set('Cross-Origin-Resource-Policy','same-origin');
   return new Response(r.body,{status:r.status,headers});
  }).catch(()=>new Response('Verified model unavailable',{status:503})));
  return;
 }
 if(url.pathname===new URL('session/player.html',root).pathname)url.search='';
 if(url.pathname===new URL(root).pathname&&['practice','import'].includes(url.searchParams.get('action')))url.search='';
 if(!assets.has(url.href))return;
 e.respondWith(caches.open(VERSION).then(async store=>{
  const r=await store.match(url.href)||await fetch(e.request);
  if(!['document','iframe','worker'].includes(e.request.destination)||!r.ok)return r;
  const headers=new Headers(r.headers);
  headers.set('Cross-Origin-Opener-Policy','same-origin');
  headers.set('Cross-Origin-Embedder-Policy','require-corp');
  return new Response(r.body,{status:r.status,headers});
 }));
});
