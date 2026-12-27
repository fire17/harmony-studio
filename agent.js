import {decodeFile,PARTS,wavHeader,unpack,floatPCM,pcm} from './audio.js';
import {original} from './original.js';
const key=location.hash.slice(1);
async function io(op,body){
  const r=await fetch('io/'+op,{headers:{'X-Harmony-Key':key},method:body?'POST':'GET',body});
  if(!r.ok)throw Error('Local I/O failed: '+op);
  return r;
}
if(key)try{
  const source=await decodeFile(await io('input'));
  for(const part of PARTS)await io(part,wavHeader(source.length,part==='vocals'));
  await original(source,{key,compact:false,write:async(k,packs)=>{
    for(let i=0;i<PARTS.length;i++)await io(PARTS[i],(i===0?floatPCM:pcm)(await unpack(packs[i])));
  }});
  await io('done','ok');
}catch(e){await io('error',e.message||'Processing failed');}
