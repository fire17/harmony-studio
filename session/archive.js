// Portable backups use the original Harmony STORED zip format. Attachments stay
// separate from the immutable, SHA-256 checked list of song assets.
import {takes,packs} from './store.js';
const encoder=new TextEncoder();
const bytes=s=>encoder.encode(JSON.stringify(s));
const hex=a=>Array.from(new Uint8Array(a),x=>x.toString(16).padStart(2,'0')).join('');
const table=Uint32Array.from({length:256},(_,i)=>{
 for(let b=0;b<8;b++)i=(i>>>1)^((i&1)?0xedb88320:0);
 return i>>>0;
});
export function crc(data){let v=0xffffffff;for(let i=0;i<data.length;i++)v=table[(v^data[i])&255]^(v>>>8);return (v^0xffffffff)>>>0;}
function header(size,fields){
 const buffer=new ArrayBuffer(size),v=new DataView(buffer);
 let at=0;
 for(const [width,x] of fields){if(width===2)v.setUint16(at,x,true);else v.setUint32(at,x,true);at+=width;}
 return buffer;
}
function entry(name,data){return {name:encoder.encode(name),blob:new Blob([data]),sum:crc(data)};}
function zip(entries){
 const body=[],directory=[];let offset=0,dirSize=0;
 for(const {name,blob,sum} of entries){
  const common=[[2,20],[2,2048],[2,0],[2,0],[2,33],[4,sum],[4,blob.size],[4,blob.size],[2,name.length],[2,0]];
  body.push(header(30,[[4,0x04034b50],...common]),name,blob);
  directory.push(header(46,[[4,0x02014b50],[2,20],...common,[2,0],[2,0],[2,0],[4,0],[4,offset]]),name);
  offset+=30+name.length+blob.size;dirSize+=46+name.length;
  if(offset+dirSize>0xffffffff||entries.length>65535)throw Error('Archive too large');
 }
 const end=header(22,[[4,0x06054b50],[2,0],[2,0],[2,entries.length],[2,entries.length],[4,dirSize],[4,offset],[2,0]]);
 return new Blob([...body,...directory,end],{type:'application/zip'});
}
export function takeArchive(f){
 const files=[entry(f.base+'.wav',f.wav),entry(f.base+'.json',f.json)];
 if(f.cwav)files.push(entry(f.base+'-clean.wav',f.cwav));
 return zip(files);
}
export async function backup(report,signal){
 const h=window.__harmony,{E,PK,REC}=h,s=E.song;
 if(!s)throw Error('No recording');
 const local=s.id.startsWith('studio-')&&s.id.length>64;
 const id=local?'h-'+s.id.slice(7,67):s.id;
 const pack={format:1,minApp:42,id,title:s.title,artist:s.artist||'',files:[]};
 if(s.tier!=null)pack.tier=s.tier;
 const entries=[];
 const paths=local?['song.json','cal.wav','analysis.json','melody.json']:Object.keys((await packs()).find(x=>x.id===s.id)?.files||{});
 if(local)for(let k=0;k<s.chunks;k++)for(const stem of s.stems)if(!stem.take)paths.push(stem.id+'-'+String(k).padStart(2,'0')+'.wav');
 if(!paths.includes('song.json'))throw Error('Incomplete project');
 for(const [index,path] of paths.entries()){
  signal.throwIfAborted();
  const r=await fetch(E.base+path);
  if(!r.ok){if(local&&['analysis.json','melody.json'].includes(path))continue;throw Error('Missing file');}
  let content=new Uint8Array(await r.arrayBuffer());
  if(path==='song.json'){const meta=JSON.parse(new TextDecoder().decode(content));meta.id=id;content=bytes(meta);}
  pack.files.push({path,bytes:content.length,sha256:hex(await crypto.subtle.digest('SHA-256',content))});
  entries.push(entry(path,content));report(index+1,paths.length);
 }
 h.saveMix(true);
 const doc=PK.userDoc(s.id);doc.songId=id;doc.global={};
 entries.push(entry('user.json',bytes(doc)));
 for(const t of (await takes()).filter(t=>t.songId===s.id)){
  const prefix='takes/'+t.id+'/';
  const clean={...t,songId:id,pitch:undefined,devices:undefined,settings:undefined,mic:undefined};
  entries.push(entry(prefix+'take.json',bytes(clean)));
  const keys=await REC.op('tchunks','readonly',st=>st.getAllKeys(IDBKeyRange.bound(t.id+':',t.id+':\uffff')));
  for(const key of keys){
   signal.throwIfAborted();
   const pcm=await REC.op('tchunks','readonly',st=>st.get(key));
   entries.push(entry(prefix+PK.fileOf(key),new Uint8Array(pcm.buffer,pcm.byteOffset,pcm.byteLength)));
  }
 }
 entries.unshift(entry('pack.json',bytes(pack)));
 return {blob:zip(entries),name:id+'.hsong'};
}
export function nativeSave(name,blob){
 const host=parent!==window&&parent.HarmonyHost?parent:window;
 if(host.harmonyNext)throw Error('Busy');
 let pos=0;
 host.harmonyNext=async()=>{
  if(pos===blob.size){host.harmonyNext=null;host.HarmonyHost.finishExport();return;}
  const data=new Uint8Array(await blob.slice(pos,pos+196608).arrayBuffer());pos+=data.length;
  let s='';for(let i=0;i<data.length;i+=8192)s+=String.fromCharCode(...data.subarray(i,i+8192));
  host.HarmonyHost.writeChunk(btoa(s));
 };
 host.HarmonyHost.beginExport(name);
}
export async function restore(file,id,entries,dataOf){
 const h=window.__harmony,rec=h.REC;
 const read=async e=>{
  const u=new Uint8Array(await (await dataOf(file,e)).arrayBuffer());
  if(crc(u)!==e.crc)throw Error('Damaged attachment');
  return u;
 };
 const readJson=async e=>{
  if(e.size>4*1024*1024)throw Error('Attachment too large');
  return JSON.parse(new TextDecoder().decode(await read(e)));
 };
 const exist=new Map((await takes()).map(t=>[t.id,t]));
 const ids=new Map();let added=0;
 for(const [path,desc] of entries){
  const m=/^takes\/([a-zA-Z0-9_-]{1,64})\/take\.json$/.exec(path);
  if(!m)continue;
  const tid=m[1],t=await readJson(desc);
  if(t.id!==tid||t.songId!==id||!Number.isInteger(t.sr)||t.sr<8000||t.sr>192000||!Number.isInteger(t.startF)||!Number.isInteger(t.endF)||t.startF<0||t.endF<=t.startF||t.endF>t.sr*7200||typeof t.name!=='string')throw Error('Invalid take');
  if(exist.get(tid)?.songId===id){ids.set(tid,tid);continue;}
  let next=tid;
  if(exist.has(tid))next='t'+hex(crypto.getRandomValues(new Uint8Array(10)));
  ids.set(tid,next);
  const prefix='takes/'+tid+'/',blocks=[];
  let n=0;
  for(const [name,e] of entries){
   if(!name.startsWith(prefix))continue;
   const q=/^(a|c|r|r2)-(\d{1,5})\.i16$/.exec(name.slice(prefix.length));
   if(!q)continue;
   if(e.size%2||e.size>8e6||(n+=e.size)>256*1024*1024)throw Error('Invalid take chunk');
   const key=next+':'+(q[1]==='a'?'':q[1]+':')+q[2];
   blocks.push([key,new Int16Array((await read(e)).buffer)]);
  }
  if(!blocks.some(([key])=>key.split(':').length===2))throw Error('Empty take');
  const database=await rec.idb();
  await new Promise((resolve,reject)=>{
   const tx=database.transaction(['takes','tchunks'],'readwrite');
   tx.objectStore('takes').add({...t,id:next,songId:id,pitch:undefined});
   for(const [key,value] of blocks)tx.objectStore('tchunks').add(value,key);
   tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
  });
  added++;
 }
 const user=entries.get('user.json');
 if(user){
  const doc=await readJson(user);
  if(doc?.v===1&&doc.songId===id&&doc.song){
   for(const [prop,key] of [['mix','mix'],['loop','loop'],['lyrics','lyrics'],['lyricsAuto','lyrics.auto'],['take','take']]){
    const storage='harmony.'+key+'.v1.'+id;
    let value=doc.song[prop];
    if(prop==='take')value=ids.get(value);
    if(value!=null&&localStorage.getItem(storage)==null)localStorage.setItem(storage,JSON.stringify(value));
   }
  }
 }
 return added;
}
