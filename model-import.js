importScripts('engine-index.js','layout.js','delivery.js','codec.js','remote.js');
self.onmessage=async({data:files})=>{
 try{
  const ready=await checkpoint.install(files,(done,total)=>postMessage({progress:Math.floor(done/total*100)}));
  postMessage({ready});
 }catch{postMessage({failed:true});}
};
