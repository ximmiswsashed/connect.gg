// The capture worker owns an exclusive handle and checkpoints a playable WAV twice per second.
let wav, bytes = 0;
function writeAll(data, at) {
  const view = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  for (let offset = 0; offset < view.length;) {
    const count = wav.write(view.subarray(offset), { at: at + offset });
    if (!count) throw Error('Device storage is full.');
    offset += count;
  }
}
function checkpoint() {
  const buffer = new ArrayBuffer(44), header = new DataView(buffer);
  const label = (pos, text) => [...text].forEach((ch, i) => header.setUint8(pos+i,ch.charCodeAt(0)));
  label(0,'RIFF'); header.setUint32(4,36+bytes,true); label(8,'WAVE'); label(12,'fmt ');
  header.setUint32(16,16,true); header.setUint16(20,1,true); header.setUint16(22,1,true);
  header.setUint32(24,16000,true); header.setUint32(28,32000,true);
  header.setUint16(32,2,true); header.setUint16(34,16,true); label(36,'data'); header.setUint32(40,bytes,true);
  writeAll(new Uint8Array(buffer),0);
  wav.flush();
}
const common = new Set('about after again also always another because before being between could during each every first from going have here into just know like look make means more most need next only other over really remember should some than that their them then there these they thing this those through today were what when where which while will with would your talking lecture important very something going'.split(' '));
function terms(text) {
  return (text.toLowerCase().match(/[a-z][a-z-]{3,}/g)||[]).filter(word=>!common.has(word));
}
// Extract complete statements from every chapter and keep their original order.
function sections(parts) {
  const result = [];
  for (let i=0; i<parts.length; i+=3) {
    const group = parts.slice(i,i+3);
    const sentences = [...new Set(group.flatMap(p=>p.text.match(/[^.!?]+(?:[.!?]+|$)/g)||[]).map(s=>s.trim()).filter(Boolean))];
    if (!sentences.length) continue;
    const freq = new Map();
    for (const sentence of sentences) for (const word of terms(sentence)) freq.set(word,(freq.get(word)||0)+1);
    const keywords = [...freq.keys()].sort((a,b)=>freq.get(b)-freq.get(a));
    const ranked = sentences.map((text,index)=>{
      const words = terms(text);
      const score = [...new Set(words)].reduce((n,w)=>n+Math.log2(1+freq.get(w)),0)/Math.sqrt(Math.max(1,words.length));
      return {text,index,score};
    });
    const points = ranked.sort((a,b)=>b.score-a.score).slice(0,4).sort((a,b)=>a.index-b.index).map(s=>s.text);
    result.push({start:group[0].start,title:keywords.slice(0,3).join(' · ') || 'Key points',points});
  }
  return result;
}
async function notes(directory, id) {
  const file = await directory.getFileHandle(id+'.wav');
  // A browser shutdown can interrupt the write between PCM data and its header.
  wav = await file.createSyncAccessHandle();
  try {
    bytes = Math.max(0, Math.floor((wav.getSize()-44)/2)*2);
    wav.truncate(44+bytes);
    checkpoint();
  } finally {
    wav.close(); wav=null;
  }
  const audio = await file.getFile();
  const info = await directory.getFileHandle(id+'.json',{create:true});
  let parts=[];
  try { parts=JSON.parse(await (await info.getFile()).text()).parts || []; } catch {}
  async function save(data) {
    const stream=await info.createWritable();
    await stream.write(JSON.stringify(data)); await stream.close();
  }
  const samples=Math.floor((audio.size-44)/2);
  const windowSize=16000*90;
  let transcribe;
  for(let pos=parts.length*windowSize;pos<samples;pos+=windowSize) {
    postMessage({status:'Preparing notes · '+Math.floor(100*pos/samples)+'%'});
    const pcm=new Int16Array(await audio.slice(44+2*pos,44+2*Math.min(samples,pos+windowSize)).arrayBuffer());
    let audible=false;
    for(const sample of pcm) if(Math.abs(sample)>64){audible=true;break;}
    let text='';
    if(audible) {
      if(!transcribe) {
        postMessage({status:'Loading English transcription model…'});
        const {pipeline,env}=await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.2/dist/transformers.min.js');
        env.allowLocalModels=false;
        env.backends.onnx.wasm.numThreads=1;
        transcribe=await pipeline('automatic-speech-recognition','onnx-community/whisper-tiny.en',{dtype:'q8',device:'wasm'});
      }
      postMessage({status:'Transcribing lecture · '+Math.floor(100*pos/samples)+'%'});
      const output=await transcribe(Float32Array.from(pcm,n=>n/32768),{chunk_length_s:30,stride_length_s:5});
      text=output.text.trim();
    }
    parts.push({start:pos/16000,text});
    await save({parts});
  }
  await save({parts,sections:sections(parts),complete:true});
  postMessage({done:true});
}
onmessage=async ({data})=>{
  try {
    if(data.open) {
      wav=await data.open.createSyncAccessHandle();
      checkpoint(); postMessage({ready:true});
    } else if(data instanceof Int16Array) {
      writeAll(data,44+bytes); bytes+=data.byteLength; checkpoint();
    } else if(data==='end') {
      wav.close(); wav=null; postMessage({saved:true});
    } else if(data.notes) await notes(data.directory,data.notes);
  } catch(error) {
    if(wav) {try{wav.close();}catch{} wav=null;}
    postMessage({error:error.message || String(error)});
  }
};
