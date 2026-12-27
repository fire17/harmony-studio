// Decode high bytes with byte rANS. Lower bytes are literal, preserving the
// complete binary32 vocal parameters and the exact binary16 instrument values.
function unpackModel(bytes, net, size) {
 const width=net==='sw'?2:4, count=size/width;
 if(!Number.isInteger(count)||bytes.length<516+count*(width-1))throw Error('Short model block');
 const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 const lut=new Uint8Array(16384),cdf=new Uint16Array(256),freq=new Uint16Array(256);
 let sum=0;
 for(let b=0;b<256;b++){
  const f=freq[b]=view.getUint16(b*2,true);
  cdf[b]=sum;
  lut.fill(b,sum,sum+f);sum+=f;
 }
 if(sum!==16384)throw Error('Bad model table');
 const out=new Uint8Array(size);
 let x=view.getUint32(512,true),end=bytes.length,low=516;
 const boundary=516+count*(width-1);
 for(let i=0;i<size;i+=width){
  const slot=x&16383,b=lut[slot];
  out[i]=bytes[low++];
  if(width===4){out[i+1]=bytes[low++];out[i+2]=bytes[low++];}
  out[i+width-1]=b;
  x=freq[b]*(x>>>14)+slot-cdf[b];
  while(x<8388608){
   if(end<=boundary)throw Error('Truncated model');
   x=x*256+bytes[--end];
  }
 }
 if(end!==boundary||x!==8388608)throw Error('Bad model end state');
 return out.buffer;
}
