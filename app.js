import {audition} from './preview.js';
import {original,remix} from './original.js';
import {QuickAudio,tytFailure} from './quick.js';
import {SR,B,PARTS,decodeSamples,partsOf,peaks,makeBuffer,blockCount,lengthOf} from './audio.js';
import * as db from './library.js';
import {sessionUsage,packs} from './session/store.js';
import {Mixer} from './mixer.js';
import {$,init,t,icon,el,btn,time,size,colors,rtl} from './ui.js';
init();
const mix=new Mixer(onTransport);
let incoming=null,current=null,job=null,page='studio',toastTimer,mark,lastPixel=-1,exporting=false;
let animation=0;
const selected=new Set(),native=!!window.HarmonyHost,baseTitle='Harmony Studio';
const flags={};
const engineLabel=track=>track.engine==='natan'?'Kim + BS-Roformer-SW':track.engine==='kim'?'Kim':'HT-Demucs';
const nativeStudio=window.harmonyOriginal===true;
if(nativeStudio)$('engineSize').textContent=t('localEngine');

const post=(name,body='',signal)=>fetch('api/'+name,{method:'POST',body,signal,headers:{'X-Harmony':'studio'}});
const safe=fn=>(...args)=>Promise.resolve().then(()=>fn(...args)).catch(showError);
function showError(err){
 console.error(err);toast(err.name==='QuotaExceededError'?t('space'):err.name==='AbortError'?'':err.human||t('failed'));
}
function toast(msg){
 clearTimeout(toastTimer);$('toast').textContent=msg;$('toast').hidden=!msg;
 toastTimer=setTimeout(()=>$('toast').hidden=true,4800);
}
function dialog(title,...nodes){
 $('dlgtitle').textContent=title;$('dlgbody').replaceChildren(...nodes);
 if(!$('dialog').open)$('dialog').showModal();
}
function onTransport(err){
 if(window.HarmonyAudio){
  window.HarmonyAudio.setState(!!mix.playing);
  if(current)window.HarmonyAudio.setNow(current.title,'Harmony',lengthOf(current)*1000,mix.time*1000);
 }
 if(err)showError(err);
 $('play').replaceChildren(icon(mix.playing?'pause':'play'));
 $('play').setAttribute('aria-label',mix.playing?'Pause':'Play');
 if(mix.track)paint(true);
 if(mix.playing&&!animation)animation=requestAnimationFrame(animate);
}
function animate(){
 animation=0;if(!mix.playing)return;
 paint();animation=requestAnimationFrame(animate);
}
function paint(force=false){
 if(!current||$('deck').hidden||page!=='studio')return;
 const pos=mix.time,dur=lengthOf(current);
 const pct=Math.max(0,Math.min(1,pos/dur)),canvas=$('wave');
 const w=canvas.clientWidth,h=canvas.clientHeight;
 if(w<1||h<1)return;
 const x=Math.round(pct*w);
 if(!force&&x===lastPixel)return;
 lastPixel=x;
 $('seek').value=pct*1000;$('elapsed').textContent=time(pos);
 const ratio=Math.min(devicePixelRatio,2);
 if(canvas.width!==Math.round(w*ratio)||canvas.height!==Math.round(h*ratio)){canvas.width=Math.round(w*ratio);canvas.height=Math.round(h*ratio);}
 const c=canvas.getContext('2d');c.setTransform(ratio,0,0,ratio,0,0);c.clearRect(0,0,w,h);
 if(mix.loop||mark!=null){
  const start=mix.loop?mix.loop[0]:mark,end=mix.loop?mix.loop[1]:pos;
  c.fillStyle='#cefa8029';c.fillRect(w*start/dur,0,w*(end-start)/dur,h);
 }
 const count=Math.floor(w/4),p=current.peaks;
 for(let a=0;a<count;a++){
  const v=p[Math.floor(a/count*p.length)]||0,hh=Math.max(3,Math.min(h-4,v*h));
  c.fillStyle=a/count<pct?'#cefa80':a/count<mix.ready*B/current.frames?'#af9ae9':a/count<mix.bandReady*B/current.frames?'#77d5cf':mix.drafts.has(Math.floor(a/count*current.frames/B))?'#e9bc75':'#6b6d78';
  c.beginPath();c.roundRect(a*4,(h-hh)*.5,2.7,hh,1.4);c.fill();
 }
 c.fillStyle='#f6fff0';c.fillRect(x,0,1.5,h);
}
new ResizeObserver(()=>paint(true)).observe($('wave'));
function setProgress(message,frac){
 $('phase').textContent=message;
 $('percent').textContent=frac==null?'':Math.round(100*frac)+'%';
 const meter=$('progress').querySelector('progress');
 if(frac==null)meter.removeAttribute('value');else meter.value=frac;
}
function status(){
 const separated=mix.ready||mix.bandReady||mix.drafts.size;
 const preview=!separated&&mix.preview;
 const complete=current&&!job;
 $('progress').hidden=$('cancel').hidden=!job;
 $('save').disabled=!complete||exporting;

 $('play').disabled=!mix.track;
 $('karaoke').disabled=!(separated||preview);
 const count=current?.kept?.length;
 const ready=count&&count<PARTS.length?count+' '+t('activeParts'):t('done');
 $('subtitle').textContent=[time(current?.frames/SR||0),complete?(current?.parts?ready+' · '+engineLabel(current):'4 · Spleeter'):mix.drafts.size?t('draft'):mix.bandReady? t('bandReady')+' '+time(Math.min(mix.bandReady*B/SR,current.frames/SR)):mix.ready?time(Math.min(mix.ready*B/SR,current.frames/SR))+' · '+t('done'):preview?t('voiceReady'):t('listen')].join('   ·   ');
 $('again').hidden=!(complete&&current.engine!=='natan');
 if(complete&&current.kept?.length<6)$('subtitle').textContent+=' · '+t('folded')+' '+PARTS.filter(id=>!current.kept.includes(id)).map(t).join(', ');
 const mode=separated?'ready':preview?'preview':'waiting';
 if($('channels').dataset.mode===mode&&$('channels').childElementCount===partsOf(current).length){apply(false);paint(true);return;}
 $('channels').dataset.mode=mode;
 $('channels').replaceChildren();
 partsOf(current).forEach((part,i)=>{
  const waiting=!separated&&(!preview||i>=2);
  const name=t(preview&&i===1?'backing':part),row=el('div','channel'+(waiting?' waiting':''));
  row.style.setProperty('--tone',colors[i]);
  const title=el('div','stem');title.append(icon(part),name);
  const actions=el('div','actions');
  const mute=btn('mute',t('mute'),()=>{mix.solo=-1;if(mix.mute.has(i))mix.mute.delete(i);else mix.mute.add(i);apply();});
  const solo=btn('solo',t('solo'),()=>{mix.solo=mix.solo===i?-1:i;apply();});
  mute.disabled=solo.disabled=waiting;
  actions.append(mute,solo);
  const fader=el('div','fader'),slider=el('input'),out=el('output');
  slider.type='range';slider.min=0;slider.max=125;slider.disabled=waiting;slider.dir='ltr';slider.setAttribute('aria-label',name);
  slider.oninput=()=>{mix.level[i]=+slider.value/100;apply();};
  fader.append(slider,out);row.append(title,actions,fader);$('channels').append(row);
 });
 apply(false);paint(true);
}
function apply(store=true){
 mix.apply();
 [...$('channels').children].forEach((row,i)=>{
  row.classList.toggle('muted',!mix.volume(i));
  const pressed=(id,on)=>{const b=row.querySelector('.'+id);b.classList.toggle('on',on);b.setAttribute('aria-pressed',String(on));};
  pressed('mute',mix.mute.has(i));pressed('solo',mix.solo===i);
  const v=Math.round(mix.level[i]*100);
  row.querySelector('input').value=v;row.querySelector('output').textContent=v+'%';
 });
 $('karaoke').setAttribute('aria-pressed',String(mix.mute.has(0)&&mix.solo<0));
 if(store&&current&&!job){
  localStorage.setItem('mix.'+current.id,JSON.stringify({level:mix.level,mute:[...mix.mute],solo:mix.solo}));
 }
}
function renderDeck(){
 const opened=!!current;
 $('welcome').hidden=opened;$('deck').hidden=!opened;
 if(!opened){document.title=baseTitle;return;}
 document.title=current.title+' · Harmony Studio';
 $('name').textContent=current.title;$('duration').textContent=time(lengthOf(current));$('speed').value=String(mix.speed);
 mark=null;$('loop').textContent='A–B';$('loop').classList.remove('on');status();
}
function release(){
 unmount();
 mix.load(null);current=null;renderDeck();
}
async function change(p){
 if(p!=='studio'&&occupied()){toast(t('busyTake'));return;}
 if(p!=='studio')player()?.pause();
 page=p;
 for(const key of ['studio','storage','library'])$(key).hidden=key!==p;
 document.querySelectorAll('nav button').forEach(b=>{b.classList.toggle('on',b.dataset.page===p);if(b.dataset.page===p)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');});
 if(p==='studio')paint(true);
 window.scrollTo(0,0);await lists();
}
function tile(s,manage=false){
 const item=el(manage?'label':'button','track');
 const symbol=el('span','tile');symbol.append(icon('chip'));symbol.style.setProperty('--hue',colors[parseInt(s.id.slice(0,2),16)%4]);
 const words=el('div','words'),title=el('b','',s.title);title.dir='auto';
 words.append(title,el('small','',(s.parts?engineLabel(s):'4 · Spleeter')+' · '+time(lengthOf(s))+' · '+size(s.bytes)+' · '+new Date(s.created).toLocaleDateString(document.documentElement.lang)));
 item.append(symbol,words);
 if(manage){
  const check=el('input');check.type='checkbox';check.checked=selected.has(s.id);check.onchange=()=>{if(check.checked)selected.add(s.id);else selected.delete(s.id);summary();};
  item.append(check);
 }else{item.append(icon('play'));item.onclick=safe(()=>openSaved(s,true));}
 return item;
}
function blank(empty=true){
 const box=el('div','blank'),copy=el('div');
 copy.append(el('b','',t(empty?'empty':'none')));if(empty)copy.append(t('hint'));
 box.append(icon('library'),copy);return box;
}
let listing=[],imports=[];
function packTile(pack){
 const item=el('button','track');
 const tile=el('span','tile');tile.append(icon('play'));
 const words=el('div','words'),title=el('b','',pack.title);title.dir='auto';
 words.append(title,el('small','',[pack.artist,'.hsong',size(pack.packBytes||0)].filter(Boolean).join(' · ')));
 item.append(tile,words,icon('play'));
 item.onclick=safe(async()=>{
  if(job||exporting||occupied()){toast(t(occupied()?'busyTake':'changing'));return;}
  release();await change('studio');mount('',true,pack);
 });
 return item;
}
function summary(){
 const picked=listing.filter(s=>selected.has(s.id));
 $('delete').disabled=!picked.length||!!job||exporting;
 $('delete').querySelector('span').textContent=t('remove')+(picked.length?' · '+size(picked.reduce((a,b)=>a+b.bytes,0)):'');
}
function filter(){
 const words=$('filter').value.toLocaleLowerCase().trim().split(/\s+/);
 const matched=[...listing,...imports].filter(s=>{
  const text=[s.title,s.artist].join(' ').toLocaleLowerCase();
  return words.every(w=>text.includes(w));
 });
 if($('sort').value==='title')matched.sort((a,b)=>a.title.localeCompare(b.title));
 if($('sort').value==='large')matched.sort((a,b)=>(b.bytes??b.packBytes)-(a.bytes??a.packBytes));
 $('tracks').replaceChildren(...(matched.length?matched.map(x=>x.frames?tile(x):packTile(x)):[blank(!listing.length&&!imports.length)]));
}
async function lists(){
 listing=await db.songs();
 if(page==='library')imports=await packs().catch(()=>[]);
 filter();
 $('recent').replaceChildren(...(listing.length?listing.slice(0,4).map(s=>tile(s)):[blank()]));
 const sorted=listing.slice().sort((a,b)=>b.bytes-a.bytes);
 $('manage').replaceChildren(...(sorted.length?sorted.map(s=>tile(s,true)):[blank()]));
 const total=listing.reduce((a,s)=>a+s.bytes,0);$('size').textContent=size(total);
 $('breakdown').replaceChildren(...sorted.map((s,i)=>{
  const bar=el('span');bar.style.setProperty('--tone',colors[i%4]);bar.style.flex=String(s.bytes);bar.title=s.title+' · '+size(s.bytes);return bar;
 }));
 summary();
 const q=await db.quota();
 $('quota').textContent=[listing.length+' '+t(listing.length===1?'single':'imported'),q.quota?size(Math.max(0,q.quota-q.usage))+' '+t('available'):''].filter(Boolean).join(' · ');
 if(page==='storage'){
   const extras=await sessionUsage().catch(()=>[]);
   $('performanceStorage').hidden=!extras.length;
   $('extras').replaceChildren(...extras.map(({title,bytes,action})=>{
     const row=btn('track','',()=>rehearse(action)),words=el('span','words');
     words.append(el('b','',t(title)),el('small','',size(bytes)));row.append(icon('record'),words,el('span','',t('manageSession')));return row;
   }));
 }
 $('persist').hidden=!navigator.storage?.persist||!!(await navigator.storage?.persisted?.());
}
async function openSaved(s,play=false){
 if(job||exporting){toast(t('changing'));return;}
 unmount();
 mix.load(s);current=s;
 try{
  const m=JSON.parse(localStorage.getItem('mix.'+s.id));
  if(m){mix.level=m.level;mix.mute=new Set(m.mute);mix.solo=m.solo;}
 }catch{}
 renderDeck();await change('studio');mount('',play);
}
function processing(active){
 for(const btn of document.querySelectorAll('[data-add],#home,#lang,#online,#sessionStart,#quality,#pack'))btn.disabled=active;
}
const compactDevice=()=>/iPhone|iPad|Android/i.test(navigator.userAgent)||navigator.maxTouchPoints>1||navigator.deviceMemory<=4;
const hex=digest=>Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('');
// Match the exact samples seen by the separator, regardless of tags and
// container headers. Memory stays bounded to one chunk per digest call.
async function pcmKey(audio,signal){
 const chunks=[new TextEncoder().encode('studio-kim-sw-26/'+audio.sampleRate+'/'+audio.length+'/')];
 for(let c=0;c<2;c++){
  const x=audio.getChannelData(c%audio.numberOfChannels);
  for(let i=0;i<x.length;i+=1<<20){
   signal.throwIfAborted();
   chunks.push(await crypto.subtle.digest('SHA-256',x.subarray(i,i+(1<<20))));
  }
 }
 return hex(await crypto.subtle.digest('SHA-256',await new Blob(chunks).arrayBuffer()));
}
async function importAudio(file,title='',remote=null){
 if(job||exporting)throw Object.assign(Error('Busy'),{human:t('changing')});
 unmount();const engine=remote?.saved?'natan':quality();
 $('again').hidden=true;
 const controller=new AbortController();job=controller;processing(true);
 const signal=controller.signal;
 const started=performance.now();
 mix.stop();current=null;mix.load(null);
 $('welcome').hidden=true;$('deck').hidden=false;
 $('name').textContent=title||file?.name||'Audio';$('channels').replaceChildren();$('progress').hidden=$('cancel').hidden=false;
 $('play').disabled=$('save').disabled=$('karaoke').disabled=true;$('subtitle').textContent='';
 $('wave').getContext('2d').clearRect(0,0,$('wave').width,$('wave').height);
 const stream=remote?.stream;
 incoming=stream;
 const cancelStream=()=>stream?.close();
 signal.addEventListener('abort',cancelStream,{once:true});
 let closePreview;
 if(stream){
  $('play').disabled=false;
  $('duration').textContent=time(remote.duration||0);$('elapsed').textContent='0:00';
  $('play').replaceChildren(icon(stream.playing?'pause':'play'));
  const update=()=>{
   if(stream.closed||stream!==incoming)return;

   const sec=stream.seconds;
   $('elapsed').textContent=time(stream.position);
   $('subtitle').textContent=sec?time(sec)+(remote.duration?' / '+time(remote.duration):''):'tyt';
   setProgress(sec?t('receiving'):t('connecting'),sec&&remote.duration?Math.min(.99,sec/remote.duration):undefined);
  };
  stream.opening=true;stream.ondata=update;update();
 }else setProgress(t('decode'));
 let staged='',wake;
 const compact=compactDevice();
 try{
  await change('studio');signal.throwIfAborted();
  if(!remote?.saved&&!stream&&(!file.size||file.size>(compact?180e6:600e6)))throw Object.assign(Error('File size'),{human:t('error')});
  try{wake=await navigator.wakeLock?.request('screen');}catch{}
  let data=remote?.saved?new TextEncoder().encode(remote.id?'tyt:'+remote.id:'saved:'+remote.saved.id):stream?new TextEncoder().encode('tyt:'+remote.id):await file.arrayBuffer();signal.throwIfAborted();
  const source=await crypto.subtle.digest('SHA-256',data);
  const rawHash=hex(source);
  let audio;
  let id=hex(await crypto.subtle.digest('SHA-256',new Uint8Array([...new Uint8Array(source),6,2])));
  if(!stream&&!remote?.saved){
   const saved=(await db.songs()).find(s=>s.engine==='natan'&&s.rawHash===rawHash);
   if(saved){signal.throwIfAborted();job=null;await openSaved(saved);toast(t('cached'));return saved;}
   audio=await decodeSamples(data);data=null;signal.throwIfAborted();
   if(!audio.length||audio.duration>(compact?720:2400))throw Object.assign(Error('Duration'),{human:t('error')});
   id=await pcmKey(audio,signal);
  }
  async function run(){
   const existing=await db.find(id);signal.throwIfAborted();
   if(existing){job=null;await openSaved(existing);toast(t('cached'));return existing;}
   if(remote?.saved){
    setProgress(t('rebuilding'));audio=await remix(remote.saved,signal);
   }else if(stream){

    stream.ondata();
    const ok=await stream.ready;signal.throwIfAborted();
    if(!ok||stream.closed)throw Object.assign(Error('Stream'),{human:tytMessage(stream.error)});
    audio=makeBuffer(stream.samples());
    remote.follow=stream.playing?stream.position:null;
    stream.close();incoming=null;
   }
   data=null;signal.throwIfAborted();
   if(!audio.length||audio.duration>(compact?720:2400))throw Object.assign(Error('Duration'),{human:t('error')});
   const quota=await db.quota();
   if(quota.quota&&quota.quota-quota.usage<audio.length*28+1048576)throw new DOMException('Storage','QuotaExceededError');
   current={id,parts:PARTS,engine,title:(title||file.name.replace(/\.[^.]*$/,'')||'Audio').slice(0,160),frames:audio.length,peaks:peaks(audio),created:Date.now(),bytes:0};
   if(!remote)current.rawHash=rawHash;
   if(remote?.id)current.video=remote.id;
   if(remote?.artist||remote?.saved?.artist)current.artist=remote.artist||remote.saved.artist;
   if(remote?.saved)current.restoredFrom=remote.saved.id;
   mix.load(current,audio);renderDeck();
   if(remote?.follow!=null){mix.seek(remote.follow);mix.play();}
   staged=id;await db.start(id);
   let expected=0;
   let unlocked=false;
   function unlockBand(){
    if(unlocked)return;unlocked=true;
    if(mix.solo===1){mix.solo=-1;mix.mute=new Set([0]);}
    for(const i of [2,3,4,5]){mix.level[i]=mix.level[1];if(mix.mute.has(1))mix.mute.add(i);}
    mix.preview=null;
   }
   setProgress(t('loading'));
   if($('quality').value==='kim')closePreview=audition(mix,signal,k=>{
    if(signal.aborted||job!==controller)return;
    if(k>=0)unlockBand();
    status();
    const now=Math.floor(mix.time*SR/B);
    if(k===now)mix.refresh();else if(k===now+1)mix.replaceUpcoming(k);
   });
   const maxError=await original(audio,{signal,compact,quick:!!closePreview,
    install:({installation,done,total})=>{
     const p=done/total;
     setProgress(t(installation==='kim'?'voiceDownload':'bandDownload')+' · '+Math.floor(100*p)+'%',p);
    },
    report:({kept,gainDb,nullDb,reused})=>Object.assign(current,{kept,gainDb,nullDb,reused}),
    stage:(stage,i,count,fraction)=>{
     const left=fraction>.04?(performance.now()-started)/1000*(1-fraction)/fraction:0;
     const eta=left>=2?' · ~'+time(Math.round(left))+' '+t('remaining'):'';
     setProgress(t(stage==='combine'?'combining':stage)+(count?' · '+i+' / '+count:'')+eta,fraction);
    },
    preview:(voice,k=0)=>{
     const pair=[makeBuffer(voice)];
     mix.early.set(k,pair);
     if(!k&&!unlocked)mix.preview=true;
     status();
     const now=Math.floor(mix.time*SR/B);
     if(k===now)mix.refresh();else if(k===now+1)mix.replaceUpcoming(k);
    },
    band:(block,k)=>{
     if(!k)unlockBand();
     mix.addBand(k,block);status();
     const now=Math.floor(mix.time*SR/B);
     if(k===now)mix.refresh();else if(k===now+1)mix.replaceUpcoming(k);
    },
    write:async(k,packs)=>{
     if(k!==expected++)throw Error('Block order');
     await db.write(id,k,packs);signal.throwIfAborted();
     current.bytes+=packs.reduce((n,p)=>n+p.data.byteLength,0);
     if(!k&&!mix.bandReady)unlockBand();
     mix.early.delete(k);mix.ready=k+1;status();
     const now=Math.floor(mix.time*SR/B);
     if(now===k||now+1===k){await mix.get(k);if(now===k)mix.refresh();else mix.replaceUpcoming(k);}
    }});
   signal.throwIfAborted();
   if(expected!==blockCount(current))throw Error('Incomplete result');
   current.maxError=maxError;
   closePreview?.();mix.preview=null;await db.commit(current);staged='';mix.source=null;audio=null;job=null;
   navigator.serviceWorker?.controller?.postMessage('inventory');
   status();apply();mount();return current;
  }
  if(navigator.locks)return await navigator.locks.request('split-'+id,{signal},run);
  return await run();
 }catch(e){
  if(staged)await db.remove([staged]).catch(()=>{});
  release();
  if(e.model)e.human=t('resumeModels');
  if(e.name!=='AbortError'&&e.name!=='QuotaExceededError')e.human=e.human||t(engine==='natan'?'originalFail':'error');
  throw e;
 }finally{
  closePreview?.();cancelStream();incoming=null;
  job=null;processing(false);wake?.release().catch(()=>{});lists().catch(showError);
 }
}
function picker(){
 if(job||exporting){toast(t('changing'));return;}
 $('file').click();
}
const frame=$('workspace');
const player=()=>frame.hidden?null:frame.contentWindow?.__harmony;
const occupied=()=>!!window.harmonyNext||!frame.hidden&&!!(frame.contentWindow?.sessionBusy?.()||frame.contentWindow?.harmonyNext);
function unmount(){
 if(occupied())throw Object.assign(Error('Recording'),{human:t('busyTake')});
 const h=player();
 if(h?.E.ready){h.pause();h.saveMix(true);}
 frame.hidden=true;frame.removeAttribute('src');$('deck').classList.remove('integrated');
}
const quality=()=>'natan';
$('again').onclick=safe(async()=>{
 if(!current||job||exporting)return;
 const saved=current;
 const completed=listing.find(s=>s.restoredFrom===saved.id&&s.engine==='natan');
 if(completed)return openSaved(completed);
 await importAudio(null,saved.title,{saved,id:saved.video});
});
$('quality').value=localStorage.getItem('harmony.monitor')==='only'?'only':'kim';
$('quality').onchange=()=>{
 localStorage.setItem('harmony.monitor',$('quality').value);
 $('qualityHint').textContent=t($('quality').value==='only'?'onlyHint':'studioHint');
};
$('quality').onchange();
function mount(action='',play=false,pack=null){
 const song=pack?.id||(current?'studio-'+current.id:'');
 const url=new URL('./session/player.html',location.href);
 if(song)url.searchParams.set('song',song);
 if(action)url.searchParams.set('action',action);
 if(song&&!pack)apply(true);
 if(!song||pack){
  $('again').hidden=true;$('welcome').hidden=true;$('deck').hidden=false;
  $('name').textContent=pack?.title||t('starter');$('subtitle').textContent=pack?'.hsong':'';
  $('progress').hidden=$('cancel').hidden=true;$('save').disabled=true;
 }
 const src=url.href;
 frame.onload=()=>{
  if(frame.hidden||frame.src!==src)return;
  const doc=frame.contentDocument;
  if(!doc?.getElementById('app'))return;
  const w=frame.contentWindow;
  const timer=setInterval(()=>{
   if(frame.hidden||frame.contentDocument!==doc){clearInterval(timer);return;}
   const h=w.__harmony;
   if(h?.E.bootError){clearInterval(timer);toast(t('failed'));return;}
   if(!h?.E.ready&&!h?.E.empty)return;
   clearInterval(timer);
   const id=h.E.song?.id;
   if(id&&id!==song){
    const s=listing.find(item=>'studio-'+item.id===id);
    if(s){current=s;mix.load(s);renderDeck();}
    else{current=null;mix.load(null);$('again').hidden=true;$('name').textContent=h.E.song.title;$('subtitle').textContent='.hsong';$('save').disabled=true;}
   }
   if(h.E.ready&&id===song){
    const at=mix.time,running=mix.playing||play;
    mix.stop();if(at>0)h.seek(at);
    if(running)h.play();
   }
   if(action==='practice')doc.querySelector(h.E.ready?'#prEntry':'#prEntry3')?.click();
   $('deck').classList.add('integrated');frame.hidden=false;
  },50);
 };
 frame.hidden=false;frame.src=src;
 $('deck').classList.add('integrated');
}
function rehearse(action=''){
 if(job||exporting||occupied()){toast(t(occupied()?'busyTake':'changing'));return;}
 if(!action&&player()?.E.ready){frame.scrollIntoView({block:'nearest'});return;}
 unmount();change('studio');mount(action);
}
window.harmonyClose=()=>{if(!occupied()&&!job&&!exporting){release();change('studio');}};
window.sessionBusy=occupied;
window.__harmonyMic=ok=>frame.contentWindow?.__harmonyMic?.(ok);
window.harmonyBack=()=>{
 if(frame.hidden)return false;
 if(frame.contentWindow?.harmonyBack?.())return true;
 if(occupied())return true;
 window.harmonyClose();return true;
};
$('sessionStart').onclick=()=>rehearse('practice');
$('pack').onclick=()=>rehearse('import');
function projectExport(index){
 const h=player();
 return mix.export(index,index<0&&h?.E.ready?h.levels(partsOf(current)):null);
}
$('file').onchange=()=>{const f=$('file').files[0];$('file').value='';if(f)safe(importAudio)(f);};
document.querySelectorAll('[data-add]').forEach(b=>b.onclick=()=>picker());
document.querySelectorAll('[data-page]').forEach(b=>b.onclick=safe(()=>change(b.dataset.page)));
$('filter').oninput=$('sort').onchange=filter;
$('home').onclick=()=>{if(occupied())toast(t('busyTake'));else if(!job&&!exporting){release();change('studio');}};
$('lang').onclick=()=>{if(!job&&!occupied()){localStorage.setItem('harmony.lang',rtl?'en':'he');location.reload();}};
$('persist').onclick=safe(async()=>{toast(t(await navigator.storage.persist()?'remember':'declined'));await lists();});
$('delete').onclick=()=>{
 const ids=listing.filter(s=>selected.has(s.id)).map(x=>x.id);
 dialog(t('wipe'),el('p','',t('forever')),btn('danger',t('remove')+' · '+ids.length,safe(async()=>{
   if(job||exporting)return;
   if(ids.includes(current?.id))release();
   await db.remove(ids);ids.forEach(id=>localStorage.removeItem('mix.'+id));selected.clear();
   $('dialog').close();await lists();toast(t('deleteDone'));
 })));
};
$('cancel').onclick=()=>dialog(t('cancel'),el('p','',t('abandon')),btn('danger',t('yes'),()=>{$('dialog').close();job?.abort();}));
$('play').onclick=()=>{
 if(incoming){incoming.toggle();$('play').replaceChildren(icon(incoming.playing?'pause':'play'));return;}
 return mix.playing?mix.stop():mix.play();
};
$('seek').oninput=()=>{if(current)mix.seek(lengthOf(current)*Number($('seek').value)/1000);};
$('back').onclick=()=>{if(current)mix.seek(mix.time-5);};
$('forward').onclick=()=>{if(current)mix.seek(mix.time+5);};
$('speed').onchange=()=>{const at=mix.time;mix.speed=+$('speed').value;if(current)mix.seek(at);};
$('loop').onclick=()=>{
 if(!current)return;
 if(mix.loop){mark=mix.loop=null;$('loop').textContent='A–B';$('loop').classList.remove('on');}
 else if(mark==null){mark=mix.time;$('loop').textContent='B';$('loop').classList.add('on');toast(t('loop'));}
 else if(Math.abs(mark-mix.time)>.3){mix.loop=[mark,mix.time].sort((a,b)=>a-b);$('loop').textContent='↻';mix.seek(mix.loop[0]);}
 paint(true);
};
$('reset').onclick=()=>{mix.reset();apply();};
$('karaoke').onclick=()=>{const was=mix.mute.has(0);mix.solo=-1;mix.mute.clear();if(!was)mix.mute.add(0);apply();};
addEventListener('keydown',e=>{
 if((!current&&!incoming)||page!=='studio'||$('dialog').open||/INPUT|BUTTON|SELECT|TEXTAREA/.test(e.target.tagName))return;
 const action={Space:'play',ArrowLeft:'back',ArrowRight:'forward'}[e.code];
 if(action){
  e.preventDefault();const h=player();
  if(h?.E.ready){
   if(action==='play')h.E.playing?h.pause():h.play();
   else h.seek(Math.max(0,h.posSec()+(action==='back'?-5:5)));
  }else $(action).click();
 }
});
addEventListener('dragover',e=>{e.preventDefault();document.body.classList.add('drag');});
addEventListener('dragleave',e=>{if(!e.relatedTarget)document.body.classList.remove('drag');});
addEventListener('drop',e=>{e.preventDefault();document.body.classList.remove('drag');if(e.dataTransfer.files.length===1)safe(importAudio)(e.dataTransfer.files[0]);else toast(t('one'));});
window.launchQueue?.setConsumer(async params=>{if(params.files[0])safe(importAudio)(await params.files[0].getFile());});
addEventListener('beforeunload',e=>{if(job||occupied()){e.preventDefault();e.returnValue='';}});
function fileName(i){
 const name=current.title.replace(/[\\/:*?"<>|\x00-\x1f]/g,'-').slice(0,96);
 return name+' - '+(partsOf(current)[i]||'mix')+'.wav';
}
let exported='';
$('dialog').addEventListener('close',()=>{if(exported){const url=exported;exported='';setTimeout(()=>URL.revokeObjectURL(url),30000);}});
async function exportTrack(i){
 if(job||exporting||!current||window.harmonyNext)return;
 exporting=true;processing(true);
 const filename=fileName(i);
 try{
  dialog(t('export'),el('p','',t('working')));
  const blob=await projectExport(i);
  if(!$('dialog').open)return;
  if(native){
   // Stream through the platform's document picker, without a second file on disk.
   let pos=0;
   if(window.harmonyNext){toast(t('working'));return;}
   window.harmonyNext=async()=>{
    if(pos>=blob.size){window.harmonyNext=null;window.HarmonyHost.finishExport();return;}
    const b=new Uint8Array(await blob.slice(pos,pos+196608).arrayBuffer());pos+=b.length;
    let binary='';
    for(let j=0;j<b.length;j+=8192)binary+=String.fromCharCode(...b.subarray(j,j+8192));
    window.HarmonyHost.writeChunk(btoa(binary));
   };
   window.HarmonyHost.beginExport(filename);$('dialog').close();return;
  }
  const file=new File([blob],filename,{type:'audio/wav'}),a=el('a','secondary',t('ready'));
  exported=URL.createObjectURL(file);a.href=exported;a.download=filename;
  const buttons=[a];
  if(navigator.canShare?.({files:[file]}))buttons.unshift(btn('primary',t('share'),safe(()=>navigator.share({files:[file]}))));
  dialog(t('export'),el('p','',filename+' · '+size(file.size)),...buttons);
 }finally{exporting=false;processing(false);}
}
$('save').onclick=()=>dialog(t('export'),el('p','',t('saveInfo')),...['mix',...partsOf(current)].map((key,i)=>btn(i?'secondary':'primary',t(key),safe(()=>exportTrack(i-1)))));
function tytMessage(code){
  return t(({signin:'tytBlocked',tools:'missingTyt',busy:'tytBusy',length:'error'})[code]||'tytError');
}
$('online').onclick=()=>{
 const form=el('form','filters'),input=el('input'),items=el('div','results');
 input.type='search';input.placeholder=t('search');input.required=true;input.minLength=2;input.maxLength=160;
 const go=btn('secondary',t('search'));form.append(input,go);
 let audio,search,opening=false;
 const stop=()=>{audio?.close();audio=null;};
 function enable(on){
  opening=!on;
  for(const b of [go,input,...items.querySelectorAll('button')])b.disabled=!on;
 }
 function show(){
  $('dialog').addEventListener('close',()=>{search?.abort();stop();},{once:true});
  dialog(t('online'),el('p','',t('aboutSearch')),form,items);
 }
 function result(x){
  const title=x.title||x.id,row=el('div','track hit'),thumb=el('img'),words=el('span','words');
  const pick=btn('chooseHit',''),play=btn('circle quick',''),label=el('b','',title),detail=el('small'),note=el('small','now');
  thumb.alt='';thumb.crossOrigin='anonymous';thumb.referrerPolicy='no-referrer';thumb.src='https://i.ytimg.com/vi/'+x.id+'/mqdefault.jpg';thumb.onerror=()=>thumb.hidden=true;
  label.dir=detail.dir='auto';detail.textContent=[x.channel,x.duration?time(x.duration):''].filter(Boolean).join(' · ');
  note.setAttribute('role','status');words.append(label,detail,note);
  pick.append(thumb,words,icon('download'));pick.setAttribute('aria-label',t('openHit')+' · '+title);
  const retry=btn('secondary useChrome',t('tytChrome'));
  const local=btn('secondary',t('choose'),()=>{$('dialog').close();picker();});
  const recovery=el('div','tytRecovery');recovery.hidden=true;
  recovery.append(retry,local);row.append(pick,play,recovery);items.append(row);
  let viaChrome=false,wasImport=false;
  row.onclick=e=>{if(e.target===row)pick.click();};
  function update(state,value){
   if(row.dataset.state!==state){
    row.dataset.state=state;
    const on=state==='playing'||state==='loading';
    play.replaceChildren(icon(on?'pause':'play'));
    play.setAttribute('aria-label',t(on?'pauseHit':'playHit')+' · '+title);
    play.setAttribute('aria-pressed',String(on));
   }
   let text=state==='loading'?t('connecting'):state==='playing'?t('previewing'):'';
   if(state==='download')text=t('receiving')+' · '+time(value)+(x.duration?' / '+time(x.duration):'');
   recovery.hidden=state!=='error';
   retry.hidden=value!=='signin'||!flags.sessionRetry;
   if(state==='error')text=retry.hidden?tytMessage(value):t(viaChrome?'tytChromeFailed':'tytSignIn');
   if(note.textContent!==text)note.textContent=text;
  }
  update('idle');
  function stream(chrome=false){
   if(chrome||audio?.id!==x.id||audio.closed){
    stop();mix.stop();viaChrome=chrome;
    const request=(id,signal)=>chrome
     ?fetch('api/audio',{method:'POST',body:id,signal,headers:{'X-Harmony':'studio','X-Harmony-Browser':'chrome'}})
     :post('audio',id,signal);
    audio=new QuickAudio(x.id,request,update,compactDevice()?720:2400);
   }
   return audio;
  }
  function preview(chrome=false){
   if(opening)return;
   wasImport=false;stream(chrome).toggle();
  }
  play.onclick=safe(()=>preview());
  pick.onclick=safe(()=>openResult());
  retry.onclick=safe(()=>wasImport?openResult(true):preview(true));
  async function openResult(chrome=false){
   if(opening||job||exporting)return;
   enable(false);
   try{
    const saved=listing.find(s=>s.video===x.id&&s.engine===quality());
    if(saved){stop();$('dialog').close();await openSaved(saved,true);return;}
    wasImport=true;const selected=stream(chrome);
    if(!selected.playing)selected.toggle();
    mix.unlock().catch(()=>{});
    audio=null;$('dialog').close();
    try{await importAudio(null,title,{id:x.id,artist:x.channel,duration:x.duration,stream:selected});}
    catch(err){
     if(!selected.error||err.name==='AbortError'||$('dialog').open)throw err;
     show();update('error',selected.error);
     row.scrollIntoView({block:'nearest'});
     requestAnimationFrame(()=>{if(row.isConnected)(retry.hidden?pick:retry).focus();});
    }finally{selected.close();}
   }finally{enable(true);}
  }
 }
 form.onsubmit=async e=>{
  e.preventDefault();if(opening||go.disabled)return;
  stop();search=new AbortController();go.disabled=true;items.textContent=t('working');
  try{
   const r=await post('search',input.value.trim(),search.signal);
   if(!r.ok){
    const code=await tytFailure(r);
    items.textContent=code==='signin'||code==='busy'?tytMessage(code):t('tytSearch');
    return;
   }
   const data=await r.json();items.replaceChildren();
   for(const x of data)result(x);
   if(!data.length)items.textContent=t('searchEmpty');
  }catch{items.textContent=t('tytSearch');}finally{go.disabled=false;}
 };
 show();input.focus();
};
$('modelImport').onclick=()=>$('modelFiles').click();
$('modelFiles').onchange=()=>{
 const files=Array.from($('modelFiles').files);$('modelFiles').value='';
 if(!files.length)return;
 if(job||$('offlineSetup').disabled){toast(t('changing'));return;}
 const status=$('modelStatus'),worker=new Worker('./model-import.js');
 status.hidden=false;status.textContent=t('modelImport')+' · 0%';
 $('modelImport').disabled=$('offlineSetup').disabled=true;
 function finish(text){
  worker.terminate();status.textContent=text;
  $('modelImport').disabled=$('offlineSetup').disabled=false;
  navigator.serviceWorker?.controller?.postMessage('inventory');
 }
 worker.onerror=()=>finish(t('modelFailed'));
 worker.onmessage=({data})=>{
  if(data.progress!=null)status.textContent=t('modelImport')+' · '+data.progress+'%';
  else{
   if(data.ready)$('setupSize').hidden=true;
   finish(t(data.failed?'modelFailed':data.ready?'modelSaved':'modelPartial'));
  }
 };
 worker.postMessage(files);
};
function help(){
 const nodes=[t('guide'),t('keys'),t(nativeStudio?'localEngine':'shell')].map(x=>el('p','',x));
 if(!native&&!flags.desktop)nodes.push(el('p','',t('installInfo')));
 for(const [name,file] of [['Kim · BS-Roformer-SW','models'],['Model licenses','model-pack'],['ONNX Runtime','onnxruntime'],['Third-party notices','onnxruntime-notices']]){
  nodes.push(btn('subtle',name,safe(async()=>{
    const text=await (await fetch('licenses/'+file+'.txt')).text();
    dialog(name,el('pre','notice',text),btn('secondary',t('help'),help));
  })));
 }
 dialog(t('help'),...nodes);
}
$('help').onclick=help;
$('pro').onclick=safe(async()=>{if(!(await post('pro')).ok)throw Error('Pro');});
let installer;
window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();installer=e;$('install').hidden=false;});
function installPanel(){
 const text=(en,he)=>rtl?he:en;
 const ios=/iPad|iPhone|iPod/.test(navigator.userAgent)||navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1;
 const android=/Android/i.test(navigator.userAgent);
 const steps=ios?text('Open this page in Safari. Tap Share, then Add to Home Screen. Enable Open as Web App if offered, then tap Add.','פתחו את העמוד ב־Safari. בחרו בשיתוף, הוספה למסך הבית, פתיחה כיישום רשת אם האפשרות מופיעה, ואז הוספה.'):
  android?text('In Chrome, open the ⋮ menu, choose Add to Home screen and tap Install.','בתפריט ⋮ של Chrome בחרו בהוספה למסך הבית ואז בהתקנה.'):
  text('Use the install icon in Chrome or Edge, or choose Add to Dock from the File menu in Safari.','לחצו על סמל ההתקנה ב־Chrome או ב־Edge. ב־Safari בחרו בהוספה ל־Dock מתפריט הקובץ.');
 const nodes=[el('p','installSteps',steps)];
 if(installer)nodes.unshift(btn('primary',t('install'),safe(async()=>{
  const prompt=installer;installer=null;
  if(prompt){await prompt.prompt();if((await prompt.userChoice).outcome==='accepted')$('dialog').close();else installPanel();}
 })));
 nodes.push(el('small','installNote',text('To split offline, open Storage and download the models over Wi-Fi. Allow about 1.3 GB for the saved models. Your projects stay on this device.','להפרדה ללא רשת הורידו את המודלים דרך אחסון בחיבור Wi-Fi. נדרשים כ־1.3 ג״ב. הפרויקטים נשארים במכשיר.')));
 nodes.push(btn('secondary',t('storage'),safe(async()=>{$('dialog').close();await change('storage');})));
 nodes.push(el('b','',text('Desktop downloads','הורדה למחשב')));
 const platforms=[['Mac','macOS · Intel & Apple silicon'],['Windows','Windows · x64 & ARM64'],['Linux','Linux · x64 & ARM64']];
 for(const [key,label] of platforms){
  const link=el('a','download',label);link.append(icon('download'));link.href='https://github.com/fire17/harmony-studio/releases/download/v2.9.0/Harmony-'+key+'.zip';link.download='Harmony-'+key+'.zip';nodes.push(link);
 }
 nodes.push(el('small','installNote',text('Unzip the folder and run Harmony. These desktop builds are unsigned or ad hoc signed. Your system may show a warning. Desktop search uses locally installed TYT and FFmpeg.','חלצו את התיקייה והפעילו את Harmony. ייתכן שתוצג אזהרת חתימה. לחיפוש במחשב נדרשים TYT ו־FFmpeg.')));
 dialog(t('getApp'),...nodes);
}
$('getApp').onclick=$('install').onclick=installPanel;
window.addEventListener('appinstalled',()=>{$('getApp').hidden=$('install').hidden=true;});

async function setup(){
 if(!native&&window.desktopHarmony){
  try{
   const res=await fetch('api/health',{signal:AbortSignal.timeout(1600)});
   if(res.ok){const h=await res.json();if(h.product==='Harmony'){
     flags.desktop=true;flags.sessionRetry=h.tytApi>=2;$('online').hidden=!h.tyt;
   }}
  }catch{}
 }
 if(native||flags.desktop){$('offline').textContent=t('offline');return;}
 if(!matchMedia('(display-mode: standalone)').matches&&!navigator.standalone)$('install').hidden=$('getApp').hidden=false;
 if('serviceWorker' in navigator){
  try{
   await navigator.serviceWorker.register('./sw.js',{scope:'./'});
   const ready=await navigator.serviceWorker.ready;
   const button=$('offlineSetup');
   navigator.serviceWorker.addEventListener('message',({data})=>{
    if(data==='offline'){
     $('offline').textContent=t('offline');button.disabled=false;button.hidden=true;$('setupSize').hidden=true;
    }else if(data==='incomplete'){
     $('offline').textContent=t('cacheFailed');button.disabled=false;button.hidden=false;
    }else if(data.type==='loading'||data.type==='storage'){
     const percent=Math.floor(100*data.bytes/data.total);
     $('engineSize').textContent=size(data.bytes)+' / '+size(data.total)+' · '+percent+'%';
     if(data.type==='loading')$('offline').textContent=t('cache')+' '+percent+'%';
     if(data.bytes<data.total)button.hidden=false;
    }
   });
   button.onclick=()=>{
    button.disabled=true;$('offline').textContent=t('cache');
    ready.active?.postMessage('prepare');
   };
   ready.active?.postMessage('inventory');
  }catch(e){$('offline').textContent=t('cacheFailed');console.warn('Offline install unavailable',e);}
 }
}
const api=Object.freeze({
 version:'2.9.0',rehearse,list:db.songs,importFile:importAudio,
 state:()=>({processing:!!job,track:current?.id,parts:current?partsOf(current):[],engine:current?.engine,playing:incoming?.playing??player()?.E.playing??mix.playing,seconds:incoming?.position??(player()?.E.ready?player().posSec():mix.time),readyBlocks:mix.ready,instrumentPreviewBlocks:job?mix.bandReady+mix.drafts.size:0,studioPreviewBlocks:job?mix.bandReady:0,quickBlocks:[...mix.drafts.keys()],preview:!!job&&!!(mix.preview||mix.bandReady||mix.drafts.size),stage:job?$('phase').textContent:current?'ready':'idle'}),
 open:async id=>{const s=await db.find(id);if(!s)throw Error('Not found');return openSaved(s);},
 cancel:()=>job?.abort(),exportWav:part=>{
  if(!current||job||!['mix',...partsOf(current)].includes(part))throw Error('Select a completed result and part');
  return projectExport(partsOf(current).indexOf(part));
 }
});
window.Harmony=api;
window.harmonyControl={play:()=>{if(player()?.E.ready)player().play();else if(incoming){if(!incoming.playing)$('play').click();}else if(!mix.playing&&current)mix.play();},pause:()=>{if(incoming?.playing)$('play').click();player()?.pause();mix.stop();},background:value=>frame.contentWindow?.harmonyControl?.background?.(value)};
if('mediaSession' in navigator)for(const [key,f] of Object.entries(window.harmonyControl)){
 try{navigator.mediaSession.setActionHandler(key,f);}catch{}
}
async function libraryLink(){
 const query=new URLSearchParams(location.hash.slice(1)).get('library');
 if(query===null||job||exporting||occupied())return false;
 $('filter').value=query.slice(0,160);
 await change('library');
 return true;
}
addEventListener('hashchange',safe(libraryLink));
setup();safe(async()=>{
 await db.cleanup();await change('studio');
 const args=new URLSearchParams(location.search);
 if(window.HarmonyHost&&/^incoming\/[0-9a-f-]{36}$/.test(args.get('incoming'))){
  history.replaceState(null,'',location.pathname);
  const r=await fetch(args.get('incoming'));if(!r.ok)throw Error('Could not open shared file');
  await importAudio(new File([await r.blob()],args.get('name')||'Audio'));return;
 }
 if(['practice','import'].includes(args.get('action'))){
  history.replaceState(null,'',location.pathname);rehearse(args.get('action'));return;
 }
 if(await libraryLink())return;
 const returned=sessionStorage.getItem('studio.return');sessionStorage.removeItem('studio.return');
 if(returned){const {id,sec}=JSON.parse(returned),s=await db.find(id);if(s){await openSaved(s);mix.seek(sec||0);}}
})();
