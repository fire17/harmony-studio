// Keep imported packs in IndexedDB, including on WebKit where synthetic
// CacheStorage responses can disappear after a cross-document navigation.
let packsDB;
function openPacks(){
 return packsDB??=new Promise((resolve,reject)=>{
  const req=indexedDB.open('harmony-session-packs',1);
  req.onupgradeneeded=()=>{
   req.result.createObjectStore('library',{keyPath:'id'});
   req.result.createObjectStore('chunks');
   req.result.createObjectStore('imports',{keyPath:'run'});
  };
  req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
 });
}
async function tx(names,mode,run){
 const db=await openPacks();
 return new Promise((resolve,reject)=>{
  const t=db.transaction(names,mode);
  t.onabort=()=>reject(t.error||Error('Storage unavailable'));
  try{
   const req=run(...names.map(name=>t.objectStore(name)));
   t.oncomplete=()=>resolve(req?.result);
  }catch(e){t.abort();reject(e);}
 });
}
const span=run=>IDBKeyRange.bound([run,''],[run,'\uffff']);
async function discard(run){
 await tx(['imports','chunks'],'readwrite',(imports,chunks)=>{
  const r=imports.get(run);
  r.onsuccess=()=>{if(r.result){chunks.delete(span(run));imports.delete(run);}};
 });
}
export async function packs(){
 const pending=await tx(['imports'],'readonly',s=>s.getAll());
 for(const x of pending)if(Date.now()-x.at>3600000)await discard(x.run);
 return tx(['library'],'readonly',s=>s.getAll());
}
export async function packData(id,path){
 const row=await tx(['library'],'readonly',s=>s.get(id));
 return row?tx(['chunks'],'readonly',s=>s.get([row.run,path])):null;
}
export async function writePack(row,blobs,progress){
 const run=Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
 await tx(['imports'],'readwrite',s=>s.add({run,at:Date.now()}));
 try{
  for(const [path,file] of blobs){
   const bytes=await file.arrayBuffer();
   await tx(['chunks','imports'],'readwrite',(s,p)=>{s.put(bytes,[run,path]);p.put({run,at:Date.now()});});
   progress(bytes.byteLength);
  }
  // Readers see the last completed version until every new chunk has landed.
  await tx(['library','chunks','imports'],'readwrite',(lib,chunks,imports)=>{
   const old=lib.get(row.id);
   old.onsuccess=()=>{
    if(old.result)chunks.delete(span(old.result.run));
    lib.put({...row,run});imports.delete(run);
   };
  });
 }catch(e){await discard(run);throw e;}
}
export async function removePack(id){
 await tx(['library','chunks'],'readwrite',(lib,chunks)=>{
  const old=lib.get(id);
  old.onsuccess=()=>{if(old.result){chunks.delete(span(old.result.run));lib.delete(id);}};
 });
}

let recDB;
function recordings(){
 return recDB??=new Promise((resolve,reject)=>{
  const r=indexedDB.open('harmony',1);
  r.onupgradeneeded=()=>{r.result.createObjectStore('takes',{keyPath:'id'});r.result.createObjectStore('tchunks');};
  r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
 });
}
export async function takes(){
 const db=await recordings();
 return new Promise((resolve,reject)=>{
  const r=db.transaction('takes').objectStore('takes').getAll();
  r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
 });
}
export async function takeSizes(){
 const db=await recordings(),sizes=new Map();
 return new Promise((resolve,reject)=>{
  const tx=db.transaction('tchunks'),r=tx.objectStore('tchunks').openCursor();
  r.onsuccess=()=>{
   const item=r.result;if(!item)return;
   const id=String(item.key).split(':')[0];
   sizes.set(id,(sizes.get(id)||0)+(item.value?.byteLength||0));item.continue();
  };
  tx.oncomplete=()=>resolve(sizes);tx.onabort=()=>reject(tx.error);
 });
}
export async function deleteTake(id){
 const db=await recordings();
 return new Promise((resolve,reject)=>{
  const tx=db.transaction(['takes','tchunks'],'readwrite'),blocks=tx.objectStore('tchunks');
  tx.objectStore('takes').delete(id);
  blocks.delete(IDBKeyRange.bound(id+':',id+':\uffff'));blocks.delete('voice:'+id);
  tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
 });
}
export async function sessionUsage(){
 const [packsHere,recs]=await Promise.all([packs().catch(()=>[]),takes()]);
 const items=[];
 if(packsHere.length)items.push({title:'packs',bytes:packsHere.reduce((s,p)=>s+(p.packBytes||0),0),action:'packs'});
 const sizes=await takeSizes();
 if(recs.length||sizes.get('pr'))items.push({title:'recordings',bytes:recs.reduce((s,r)=>s+(sizes.get(r.id)||0),sizes.get('pr')||0),action:'recordings'});
 return items;
}
