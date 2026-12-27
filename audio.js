export const SR=44100,B=448*1024,PARTS=['vocals','drums','bass','guitar','piano','other'];
export const partsOf=s=>s?.parts||['vocals','drums','bass','other'];
export const lengthOf=s=>s.frames/SR;
export const blockCount=s=>Math.ceil(s.frames/B);
export function peaks(buf,count=440){
  const channel=buf.getChannelData(0),step=channel.length/count,values=[];
  for(let i=0;i<count;i++){
    let p=0;
    for(let j=Math.floor(i*step);j<Math.floor((i+1)*step);j+=4)p=Math.max(p,Math.abs(channel[j]));
    values.push(+Math.sqrt(p).toFixed(3));
  }
  return values;
}
export async function unpack({n,gain,data,float}){
  if(float)return [new Float32Array(data,0,n),new Float32Array(data,4*n,n)];
  const raw=new Uint8Array(data.byteLength===4*n?data:await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
  if(raw.length!==4*n)throw Error('Incomplete audio block');
  const pair=[new Float32Array(n),new Float32Array(n)];
  for(let c=0;c<2;c++){
    let last=0;
    for(let i=0;i<n;i++){
      last=((last+raw[c*n+i]+(raw[(c+2)*n+i]<<8))<<16)>>16;
      pair[c][i]=last/gain;
    }
  }
  return pair;
}
export function makeBuffer(pair){
  const buf=new AudioBuffer({length:pair[0].length,sampleRate:SR,numberOfChannels:2});
  pair.forEach((src,c)=>buf.copyToChannel(src,c));
  return buf;
}
// Browsers can scale positive 16-bit WAV samples by 32767 and negative
// samples by 32768. Decode standard 44.1 kHz PCM identically on every device.
export async function decodeSamples(buffer){
 const d=new DataView(buffer);
 if(buffer.byteLength>=44&&d.getUint32(0)===0x52494646&&d.getUint32(8)===0x57415645){
  let channels=0,bits=0,format=0,align=0;
  for(let off=12;off+8<=buffer.byteLength;){
   const id=d.getUint32(off),size=d.getUint32(off+4,true),start=off+8;
   if(start+size>buffer.byteLength)break;
   if(id===0x666d7420&&size>=16){
    format=d.getUint16(start,true);channels=d.getUint16(start+2,true);
    if(d.getUint32(start+4,true)!==SR||channels<1||channels>2)break;
    align=d.getUint16(start+12,true);bits=d.getUint16(start+14,true);
    if(align!==channels*bits/8||!(format===1&&[16,24,32].includes(bits)||format===3&&bits===32))break;
   }else if(id===0x64617461&&align&&size&&size%align===0){
    const out=new AudioBuffer({length:size/align,sampleRate:SR,numberOfChannels:channels});
    for(let c=0;c<channels;c++){
     const x=out.getChannelData(c);
     for(let i=0,j=start+c*bits/8;i<x.length;i++,j+=align){
      x[i]=format===3?d.getFloat32(j,true):bits===16?d.getInt16(j,true)/32768:
       bits===24?(d.getUint16(j,true)+65536*d.getInt8(j+2))/8388608:d.getInt32(j,true)/2147483648;
     }
    }
    return out;
   }
   off=start+size+(size&1);
  }
 }
 return new OfflineAudioContext(2,1,SR).decodeAudioData(buffer);
}
export async function decodeFile(file){
  const audio=await decodeSamples(await file.arrayBuffer());
  if(!audio.length||!Number.isFinite(audio.duration))throw Error('Empty audio');
  return audio;
}
export function wavHeader(n,float=false){
  const bytes=float?8:4;
  const head=new ArrayBuffer(44),d=new DataView(head);
  const put=(i,s)=>[...s].forEach((c,k)=>d.setUint8(i+k,c.charCodeAt(0)));
  put(0,'RIFF');d.setUint32(4,n*bytes+36,true);put(8,'WAVEfmt ');d.setUint32(16,16,true);
  d.setUint16(20,float?3:1,true);d.setUint16(22,2,true);d.setUint32(24,SR,true);d.setUint32(28,SR*bytes,true);
  d.setUint16(32,bytes,true);d.setUint16(34,bytes*4,true);put(36,'data');d.setUint32(40,n*bytes,true);return head;
}
export function pcm(pair,scale=1){
  const out=new Int16Array(pair[0].length*2);
  for(let c=0;c<2;c++)for(let j=0;j<pair[c].length;j++)out[j*2+c]=Math.round(Math.max(-1,Math.min(1,pair[c][j]*scale))*32767);
  return out.buffer;
}

export function floatPCM(pair){
 const out=new Float32Array(pair[0].length*2);
 for(let i=0;i<pair[0].length;i++){out[2*i]=pair[0][i];out[2*i+1]=pair[1][i];}
 return out.buffer;
}
