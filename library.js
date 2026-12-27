// Only finished projects are visible. Blocks are committed with a per-import run ID.
const db=new Promise((resolve,reject)=>{
 const req=indexedDB.open('harmony-local-v2',1);
 req.onupgradeneeded=()=>{
  const d=req.result;
  d.createObjectStore('songs',{keyPath:'id'});
  d.createObjectStore('blocks');
  d.createObjectStore('pending',{keyPath:'id'});
 };
 req.onerror=()=>reject(req.error);
 req.onsuccess=()=>resolve(req.result);
});
async function transaction(names,write,fn){
 const d=await db;
 return new Promise((resolve,reject)=>{
  const tx=d.transaction(names,write?'readwrite':'readonly');
  const result=fn(...names.map(n=>tx.objectStore(n)));
  tx.oncomplete=()=>resolve(result?.result);
  tx.onabort=()=>reject(tx.error||Error('Database unavailable'));
 });
}
const range=id=>IDBKeyRange.bound([id,0],[id,Number.MAX_SAFE_INTEGER]);
const read=(store,key)=>transaction([store],false,s=>key===undefined?s.getAll():s.get(key));
export const songs=async()=>(await read('songs')).sort((a,b)=>b.created-a.created);
export const find=id=>read('songs',id);
export const block=(id,k)=>read('blocks',[id,k]);
export function start(id){return transaction(['pending'],true,p=>p.put({id,updated:Date.now()}));}
export function write(id,k,packs){
 return transaction(['blocks','pending'],true,(b,p)=>{
  b.put(packs,[id,k]);p.put({id,updated:Date.now()});
 });
}
export function commit(song){
 return transaction(['pending','songs'],true,(p,s)=>{p.delete(song.id);s.put(song);});
}
export function remove(ids){
 return transaction(['songs','blocks','pending'],true,(s,b,p)=>{
  for(const id of ids){s.delete(id);b.delete(range(id));p.delete(id);}
 });
}
export async function cleanup(){
 // In-progress work from another tab has a recent heartbeat or an exclusive lock.
 const stale=(await read('pending')).filter(x=>Date.now()-x.updated>3600000);
 for(const x of stale){
  const drop=async()=>{
   const pending=await read('pending',x.id);
   if(pending&&Date.now()-pending.updated>3600000&&!await find(x.id))await remove([x.id]);
  };
  if(navigator.locks)await navigator.locks.request('split-'+x.id,{ifAvailable:true},l=>l&&drop());
  else await drop();
 }
}
export async function quota(){
 try{return await navigator.storage.estimate();}catch{return {};}
}
// Rehearsal metadata lives alongside its project. A deletion removes both.
export const analysis=id=>block(id,Number.MAX_SAFE_INTEGER);
export function saveAnalysis(id,value){
 return transaction(['songs','blocks'],true,(s,b)=>{
  const r=s.get(id);
  r.onsuccess=()=>{if(r.result)b.put(value,[id,Number.MAX_SAFE_INTEGER]);};
 });
}
