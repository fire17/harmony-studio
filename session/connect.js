import {SR,B,partsOf,unpack,floatPCM,wavHeader} from '../audio.js';
import * as db from '../library.js';
import {takes,deleteTake,takeSizes} from './store.js';
const $=id=>document.getElementById(id);
const en=document.documentElement.lang==='en'||(localStorage.getItem('harmony.lang')||navigator.language).startsWith('en');
const labels=en?{vocals:'Vocals',drums:'Drums',bass:'Bass',guitar:'Guitar',piano:'Piano',other:'Other'}:{vocals:'שירה',drums:'תופים',bass:'בס',guitar:'גיטרה',piano:'פסנתר',other:'כל השאר'};
if(window.parent!==window)document.body.classList.add('embedded');
const localId=id=>/^studio-[0-9a-f]{64}$/.test(id||'')?id.slice(7):null;
const json=data=>new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}});
const missing=()=>new Response('',{status:404});
const C=SR*8,M=SR/10;
const args=new URLSearchParams(location.search),action=args.get('action');
const original=window.fetch.bind(window);
const base=new URL('songs/',location.href);
const info=msg=>{$('sessionInfo').textContent=msg;$('sessionInfo').hidden=!msg;};
const sources=new Map();
// Initialise a rehearsal from the current Studio mix only on its first visit.
// Afterwards rehearsal keeps its own tempo, grouped faders and recording channel.
function seedMix(s){
 const key='harmony.mix.v1.studio-'+s.id;
 if(localStorage.getItem(key))return;
 try{
  const m=JSON.parse(localStorage.getItem('mix.'+s.id));if(!m)return;
  const vol={},mute={};
  partsOf(s).forEach((id,i)=>{vol[id]=Math.round(100*Math.sqrt(m.level[i]));mute[id]=m.mute.includes(i);});
  localStorage.setItem(key,JSON.stringify({vol,mute,solo:partsOf(s)[m.solo]||null,tempo:100,semi:0}));
 }catch{}
}
function manifest(track){
 return {format:1,id:'studio-'+track.id,title:track.title,artist:track.artist||'',sampleRate:SR,frames:track.frames,
  chunkFrames:C,marginFrames:M,xfadeFrames:441,chunks:Math.ceil(track.frames/C),ext:'wav',
  stems:partsOf(track).map(id=>({id,label:labels[id]})),cal:{file:'cal.wav',peakFrame:M}};
}
// Read only the interval needed by the original scheduler. Share inflight reads
// across its concurrent channels. Nothing is transcoded on disk.
const reads=new Map();
async function part(id,k,index){
 const key=id+'-'+k;
 if(!reads.has(key)){
  const promise=db.block(id,k).then(data=>Promise.all(data.map(unpack)));
  reads.set(key,promise);
  while(reads.size>3)reads.delete(reads.keys().next().value);
 }
 return (await reads.get(key))[index];
}
async function chunk(track,name,k){
 let pair;
 if(name==='cal'){const a=new Float32Array(M*2);a[M]=.8;pair=[a,a];}
 else{
  const i=partsOf(track).indexOf(name),from=Math.max(0,k*C-M),to=Math.min(track.frames,(k+1)*C+M);
  if(i<0||from>=to)return missing();
  pair=[new Float32Array(to-from),new Float32Array(to-from)];
  for(let j=Math.floor(from/B);j*B<to;j++){
   const data=await part(track.id,j,i);
   for(let c=0;c<2;c++)pair[c].set(data[c].subarray(Math.max(0,from-j*B),to-j*B),Math.max(0,j*B-from));
  }
 }
 return new Response(new Blob([wavHeader(pair[0].length,true),floatPCM(pair)]),{headers:{'Content-Type':'audio/wav'}});
}
const reports=new Map();
async function analyse(track){
 const cached=await db.analysis(track.id);
 if(cached?.schema===1)return cached;
 const worker=new Worker(new URL('analyse.js',import.meta.url),{type:'module'});
 try{
  info(en?'Analysing vocals, tempo and chords…':'מנתחים את השירה, הקצב והאקורדים במכשיר…');
  const result=await new Promise((resolve,reject)=>{
   worker.onerror=e=>reject(Error(e.message));
   worker.onmessage=({data})=>{
    if(data.progress)info((en?'Analysing · ':'ניתוח מקומי · ')+data.progress+'%');
    else if(data.error)reject(Error(data.error));else resolve(data);
   };
   worker.postMessage({id:track.id,frames:track.frames});
  });
  await db.saveAnalysis(track.id,result).catch(()=>{});
  return result;
 }finally{worker.terminate();info('');}
}
window.fetch=async function(resource,options){
 const u=new URL(resource instanceof Request?resource.url:String(resource),location.href);
 if(u.origin!==base.origin||!u.pathname.startsWith(base.pathname))return original(resource,options);
 const [id,file]=u.pathname.slice(base.pathname.length).split('/');
 if(id==='index.json'){
  const packs=await (await original(resource,options)).json(),songs=await db.songs();
  for(const s of songs)sources.set('studio-'+s.id,s);
  return json({songs:[...songs.map(s=>({id:'studio-'+s.id,title:s.title,artist:'Studio',audio:true,studio:true,packBytes:s.bytes})),...packs.songs]});
 }
 if(!localId(id))return original(resource,options);
 const s=sources.get(id)||await db.find(localId(id));if(!s)return missing();
 if(file==='song.json'){seedMix(s);return json(manifest(s));}
 if(file==='cal.wav')return chunk(s,'cal',0);
 if(file==='analysis.json'||file==='melody.json'){
  if(!reports.has(id))reports.set(id,analyse(s).catch(e=>{console.warn(e);info('הניתוח לא הושלם. הנגן וההקלטה עדיין זמינים.');return null;}));
  const data=await reports.get(id);return data?json(file==='analysis.json'?data.analysis:data.melody):missing();
 }
 const m=/^([a-z]+)-(\d+)\.wav$/.exec(file);
 return m?chunk(s,m[1],+m[2]):missing();
};
const busy=()=>{const h=window.__harmony;return h?.REC.on||h?.REC.busy||h?.REC.asking||h?.PR.run||window.__harmonyPwa.status().state==='running';};
window.sessionBusy=busy;
const allow=()=>{if(busy()){info('סיימו את ההקלטה, התרגיל או הייבוא תחילה.');return false;}return true;};
const box=$('sessionBox'),body=$('sessionContent');
function button(text,fn){const b=document.createElement('button');b.textContent=text;b.onclick=fn;return b;}
function panel(title){
 const h=document.createElement('h3');h.textContent=title;body.replaceChildren(h);if(!box.open)box.showModal();
}
function importPack(){
 if(!allow())return;
 panel('ייבוא שיר מהרמוניה');
 const copy=document.createElement('p');copy.textContent='בחרו קובץ ‎.hsong מהמכשיר. השיר והערוצים יתווספו לספרייה. ההקלטות הקיימות נשמרות.';
 body.append(copy,button('בחירת קובץ ‎.hsong',()=>{box.close();window.Android.importPick();}));
}
async function manage(){
 if(!allow())return;
 panel('ההקלטות שלי');
 const [items,sizes]=await Promise.all([takes(),takeSizes()]);
 if(!items.length&&!sizes.get('pr'))body.append('אין הקלטות שמורות במכשיר הזה.');
 if(sizes.get('pr')){
  const h=window.__harmony,rec=h.REC,sessions=await h.prSessions();
  const keys=await rec.op('tchunks','readonly',s=>s.getAllKeys(IDBKeyRange.bound('pr:audio:','pr:audio:\uffff')));
  for(const key of keys){
    const session=sessions.find(x=>'pr:audio:'+x.id===key);
    const row=document.createElement('section'),title=document.createElement('div');
    title.textContent='הקלטת תרגול'+(session?' · '+new Date(session.at).toLocaleString():'');
    const remove=button('מחיקה',()=>{
     const yes=button('אישור מחיקת ההקלטה',async()=>{
      if(!allow())return;
      await rec.op('tchunks','readwrite',s=>s.delete(key));
      if(session){session.audio=false;await rec.op('tchunks','readwrite',s=>s.put(sessions,'pr:sessions'));localStorage.setItem('harmony.practice.v1',JSON.stringify(sessions.slice(-200)));}
      row.remove();
     });
     yes.className='remove';remove.replaceWith(yes,button('ביטול',manage));
    });
    row.append(title,button('ניגון',()=>h.prPlayRec(key.slice(9))),remove);body.append(row);
  }
 }
 for(const t of items.sort((a,b)=>b.created-a.created)){
  const row=document.createElement('section'),title=document.createElement('div');
  const song=window.__harmony.E.index?.songs?.find(x=>x.id===t.songId);
  title.textContent=[t.name,song?.title||'השיר אינו בספרייה',new Date(t.created).toLocaleDateString(),((sizes.get(t.id)||0)/1e6).toFixed(1)+' MB'].join(' · ');
  row.append(title);
  if(song)row.append(button('פתיחה',()=>{if(allow()){localStorage.setItem('harmony.take.v1.'+song.id,JSON.stringify(t.id));location.replace('?song='+encodeURIComponent(song.id));}}));
  const remove=button('מחיקה',()=>{
   const yes=button('אישור מחיקת ההקלטה',async()=>{
    if(!allow())return;
    await deleteTake(t.id);location.replace('?action=recordings');
   });
   yes.className='remove';remove.replaceWith(yes,button('ביטול',manage));
  });
  row.append(remove);body.append(row);
 }
}
$('backStudio').onclick=()=>{
 if(!allow())return;
 if(window.parent!==window){window.parent.harmonyClose?.();return;}
 const h=window.__harmony,id=localId(h.E.song?.id);
 if(id){
  sessionStorage.setItem('studio.return',JSON.stringify({id,sec:h.posSec()}));
  h.saveMix(true);
 }
 h.pause();location.assign(new URL('../',location.href));
};
$('bringPack').onclick=importPack;
$('recordings').onclick=manage;
window.addEventListener('beforeunload',e=>{if(busy()){e.preventDefault();e.returnValue='';}});
await import('./app.js');
if(parent!==window){
 const h=window.__harmony;
 const row=document.querySelector('.transport .tp-row');
 const button=(text,fn)=>{const b=document.createElement('button');b.type='button';b.className='chip jump';b.textContent=text;b.onclick=fn;return b;};
 const skip=delta=>{if(h.E.ready&&!busy())h.seek(h.posSec()+delta);};
 row.prepend(button('−5',()=>skip(-5)));row.append(button('+5',()=>skip(5)));
 let a=null,b=null,interval;
 function clear(){
  a=b=null;clearInterval(interval);loop.textContent='A–B';loop.classList.remove('on');
 }
 const loop=button('A–B',()=>{
  if(!h.E.ready||busy())return;
  if(b!=null){clear();return;}
  if(h.LOOP.on)h.loopSet(null,null,false);
  if(a===null){a=h.posSec();loop.textContent='B';loop.classList.add('on');return;}
  if(Math.abs(h.posSec()-a)<.3)return;
  [a,b]=[a,h.posSec()].sort((x,y)=>x-y);
  loop.textContent='↻';h.seek(a);
  const id=h.E.song.id;
  interval=setInterval(()=>{
   if(!h.E.ready||h.E.song.id!==id||h.LOOP.on||busy()){clear();return;}
   if(h.E.playing&&h.posSec()>=b)h.seek(a);
  },35);
 });
 document.querySelector('.rec-row').prepend(loop);
 document.querySelector('.sessionTop').prepend($('prEntry'));
 addEventListener('keydown',e=>{
  if(!h.E.ready||busy()||e.defaultPrevented||document.querySelector('dialog[open]')||/INPUT|BUTTON|SELECT|TEXTAREA/.test(e.target.tagName))return;
  if(e.code==='Space')h.E.playing?h.pause():h.play();
  else if(e.code==='ArrowLeft')skip(-5);
  else if(e.code==='ArrowRight')skip(5);
  else return;
  e.preventDefault();
 });
}
if(en){
 $('meta').dir=$('recMode').dir='ltr';
 const ui={presetNoVocals:'Karaoke',presetOnlyVocals:'Vocals only',reset:'Reset',recordings:'Recordings',backup:'Back up',prEntry:'Practice',prEntry2:'Practice',prEntry3:'Practice',recAskYes:'Headphones',recAskNo:'Speaker',sReset:'Reset',vaOpen:'Voice analysis',cpOpen:'Combine takes',lyrLookup:'Find lyrics',lyrSave:'Save',lyrCancel:'Cancel',lyrDelete:'Delete lyrics',bringPack:'Import .hsong'};
 for(const [id,text] of Object.entries(ui))if($(id))$(id).textContent=text;
 document.querySelector('#recAsk span').textContent='Recording with headphones?';
 document.querySelector('.takes-h').textContent='My takes';
 $('sLabel').dir=$('tLabel').dir='ltr';
 const words={'רק זה':'Solo','כיול':'Calibrate','כיול במחיאות כפיים':'Clap sync','🎧 מצב אוזניות':'Headphones','🔈 מצב רמקול':'Speaker','❔ אוזניות?':'Headphones?','הוספת מילים':'Add lyrics','עריכת מילים':'Edit lyrics','שירה':'Vocals','גיטרה':'Guitar','תופים':'Drums','פסנתר':'Piano','בס':'Bass','הכל':'All','מה להפריד בכל השירים':'Show separate controls for','מה שלא נבחר מתנגן יחד בערוץ אחד: ליווי.':'The other instruments share a backing fader.'};
 const translate=el=>{
  if(words[el.textContent])el.textContent=words[el.textContent];
  if(el.id==='recInfo'){
   const text=el.textContent.replace('לא בוצע כיול','Uncalibrated').replace('בלי ביטול הד','Echo cancellation off').replace('השיר יוסר מההקלטה אחרי העצירה (עדיף אוזניות)','Backing removed after recording').replace('כיול:','Latency').replace('(מחיאות)','(clap)');
   if(el.textContent!==text)el.textContent=text;
  }
 };
 const watch=new MutationObserver(changes=>{for(const c of changes)translate(c.target);});
 for(const id of ['recCal','recMode','recInfo','lyrEdit']){
  translate($(id));watch.observe($(id),{childList:true});
 }
 const fields='.solo,[data-sep],.sep-tip,.sep-h';
 document.querySelectorAll(fields).forEach(translate);
 new MutationObserver(changes=>{for(const c of changes)for(const node of c.addedNodes)node.querySelectorAll?.(fields).forEach(translate);}).observe(document.querySelector('.mixer'),{childList:true,subtree:true});
}

if(action==='import')importPack();
window.launchQueue?.setConsumer(async params=>{
 if(!params.files[0]||!allow())return;
 const file=await params.files[0].getFile();
 if(file.name.toLowerCase().endsWith('.hsong'))window.__harmonyPwa.importVia(file,'pick');
});
if(window.HarmonyHost&&/^incoming\/[0-9a-f-]{36}$/.test(args.get('incoming'))){
 history.replaceState(null,'',location.pathname);
 try{
  const r=await original('../'+args.get('incoming'));if(!r.ok)throw Error();
  const file=await r.blob();if(!file.size||file.size>800e6)throw Error();
  await window.__harmonyPwa.importVia(file,'pick');
 }catch{info('לא ניתן לפתוח את השיר. אפשר לנסות ייבוא מתוך האפליקציה.');}
}
if(action==='recordings'||action==='packs'){
 let n=0;
 const timer=setInterval(()=>{
  const {E}=window.__harmony;
  if(!E.ready&&!E.empty&&++n<150)return;
  clearInterval(timer);
  if(action==='recordings')manage();else if(!$('libBtn').hidden)$('libBtn').click();else importPack();
 },100);
}
import {backup,nativeSave,takeArchive,restore} from './archive.js';
window.restoreUserData=restore;
window.saveTake=async f=>nativeSave(f.base+'.zip',takeArchive(f));
const watch=new MutationObserver(()=>{$('backup').hidden=!window.__harmony?.E.ready;});
watch.observe($('play'),{attributes:true,attributeFilter:['disabled']});
$('backup').hidden=!window.__harmony.E.ready;
let archiveLink;
$('backup').onclick=async()=>{
 if(!allow())return;
 const controller=new AbortController();
 const stop=()=>{controller.abort();if(archiveLink){URL.revokeObjectURL(archiveLink);archiveLink=null;}};
 box.addEventListener('close',stop,{once:true});
 panel('גיבוי שיר והקלטות');
 const detail=document.createElement('p');
 detail.textContent='קובץ ‎.hsong כולל את השיר, המיקס, המילים ואת כל ההקלטות של השיר. אפשר לייבא אותו במכשיר אחר.';
 const make=button('הכנת קובץ גיבוי',async()=>{
  make.disabled=true;
  try{
   const {blob,name}=await backup((n,max)=>make.textContent='מכין · '+n+' / '+max,controller.signal);
   if(controller.signal.aborted)return;
   make.remove();
   if(window.HarmonyHost){nativeSave(name,blob);box.close();return;}
   const a=document.createElement('a');archiveLink=a.href=URL.createObjectURL(blob);a.download=name;a.textContent='שמירת גיבוי · '+(blob.size/1e6).toFixed(1)+' MB';a.style.color='#cefa80';body.append(a);
  }catch(e){if(!controller.signal.aborted){make.disabled=false;make.textContent='לא ניתן ליצור גיבוי · נסו שוב';console.warn(e);}}
 });
 body.append(detail,make);
};

{
 const go=$('speechGo'),state=$('speechStatus'),menu=$('speechLang'),label=en?'Transcribe':'תמלול';
 if(en)$('speechSummary').textContent='Transcribe vocals on this device';
 $('speechNote').textContent=en?'Whisper downloads about 80 MB once. Review the timed draft before saving. Singing can be hard to recognize.':'המודל יוריד כ־80 מ״ב פעם אחת. ייתכנו טעויות בזיהוי השירה. עברו על הטיוטה המתוזמנת לפני השמירה.';
 go.textContent=label;menu.value=en?'en':'he';
 let worker;
 const stop=()=>{worker?.terminate();worker=null;go.textContent=label;menu.disabled=false;};
 go.onclick=async()=>{
  if(worker){stop();state.textContent='';return;}
  const song=window.__harmony.E.song,id=localId(song?.id);
  if(!id)return;
  const fail=()=>{stop();state.textContent=en?'Transcription unavailable. Check the connection and free space or import lyrics.':'התמלול לא זמין. בדקו את הרשת ואת המקום הפנוי או ייבאו מילים.';};
  try{
   const w=worker=new Worker(new URL('./speech.js',import.meta.url),{type:'module'});
   w.onerror=fail;
   go.textContent=en?'Cancel':'ביטול';menu.disabled=true;
   state.textContent=en?'Preparing the vocal track…':'מכין את ערוץ השירה…';
   let count=0;
   w.onmessage=({data})=>{
    if(w!==worker)return;
    if(data.error){fail();return;}
    if(data.stage){
     if(data.stage==='chunk')count++;
     state.textContent=(en?'Transcribing…':'מתמלל…')+(count?' '+Math.min(99,Math.round(count*22*SR/song.frames*100))+'%':'');return;
    }
    stop();
    if(!data.text){state.textContent=en?'No words recognized.':'לא זוהו מילים.';return;}
    if($('lyrEditor').hidden)$('lyrEdit').click();
    if(!$('lyrText').value.trim())$('lyrText').value=data.text;
    else{
     // Never overwrite the user's draft or a lookup that finished first.
     const draft=document.createElement('textarea');draft.readOnly=true;draft.dir='auto';draft.value=data.text;
     draft.setAttribute('aria-label',en?'Transcript':'תמלול');state.replaceChildren(draft);return;
    }
    state.textContent=en?'Check the draft below, then tap Save.':'בדקו את הטיוטה ולחצו על שמירה.';
    $('lyrText').focus();
   };
   const track=await db.find(id),at=partsOf(track).indexOf('vocals');
   if(at<0)throw Error('No vocal stem');
   const samples=new Float32Array(Math.ceil(track.frames*16000/SR));
   for(let k=0;k*B<track.frames;k++){
    if(w!==worker)return;
    const channels=await unpack((await db.block(id,k))[at]);
    const pos=Math.round(k*B*16000/SR),length=Math.min(samples.length-pos,Math.round((k+1)*B*16000/SR)-pos);
    if(!length)continue;
    const ctx=new OfflineAudioContext(1,length,16000),node=ctx.createBufferSource();
    node.buffer=ctx.createBuffer(2,channels[0].length,SR);
    channels.forEach((v,c)=>node.buffer.copyToChannel(v,c));node.connect(ctx.destination);node.start();
    samples.set((await ctx.startRendering()).getChannelData(0),pos);
   }
   if(w!==worker)return;
   state.textContent=en?'Preparing Whisper…':'מכין את Whisper…';
   w.postMessage({samples,language:menu.value},[samples.buffer]);
  }catch{fail();}
 };
}
