import { createStudyNotes } from './lecture-notes.js?v=3';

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
const RATE = 16000;
const WINDOW = RATE * 90;

// Skip digital silence and very short spikes without dropping quiet speech.
function hasAudio(pcm) {
  const block = RATE / 50;
  let active = 0;
  for (let i=0;i<pcm.length;i+=block) {
    const end = Math.min(pcm.length,i+block);
    let energy=0;
    for (let j=i;j<end;j++) energy+=pcm[j]*pcm[j];
    if (energy/(end-i)>55**2 && ++active>=7) return true;
  }
  return false;
}

let transcribe;
async function getTranscriber() {
  const {pipeline,env}=await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.2/dist/transformers.min.js');
  env.allowLocalModels=false;
  env.backends.onnx.wasm.numThreads=1;
  const options={dtype:'q8',device:'wasm',progress_callback(event) {
    if(event.status==='progress' && event.file?.endsWith('.onnx')) {
      postMessage({status:'Downloading speech model · '+Math.floor(event.progress)+'%'});
    }
  }};
  try {
    return await pipeline('automatic-speech-recognition','onnx-community/whisper-base.en',options);
  } catch {
    postMessage({status:'Loading the smaller speech model…'});
    return pipeline('automatic-speech-recognition','onnx-community/whisper-tiny.en',options);
  }
}

async function notes(directory, id) {
  const file = await directory.getFileHandle(id+'.wav');
  // A browser shutdown can interrupt the write between PCM data and its header.
  wav = await file.createSyncAccessHandle();
  try {
    const size=wav.getSize();
    const header=new DataView(new ArrayBuffer(44));
    const read=wav.read(header,{at:0});
    bytes=Math.max(0,Math.floor((size-44)/2)*2);
    if(read!==44 || size!==44+bytes || header.getUint32(40,true)!==bytes) {
      wav.truncate(44+bytes);
      checkpoint();
    }
  } finally {
    wav.close(); wav=null;
  }
  const audio = await file.getFile();
  const info = await directory.getFileHandle(id+'.json',{create:true});
  const draft=await directory.getFileHandle(id+'.draft',{create:true});
  let parts=[];
  try { parts=JSON.parse(await (await draft.getFile()).text()).parts || []; } catch {}
  async function save(handle,data) {
    const stream=await handle.createWritable();
    await stream.write(JSON.stringify(data)); await stream.close();
  }
  const samples=Math.floor((audio.size-44)/2);
  for(let pos=parts.length*WINDOW;pos<samples;pos+=WINDOW) {
    const progress='Transcribing audio · '+Math.floor(100*pos/samples)+'%';
    postMessage({status:progress});
    const end=Math.min(samples,pos+WINDOW);
    const pcm=new Int16Array(await audio.slice(44+2*pos,44+2*end).arrayBuffer());
    const part={start:pos/RATE,text:'',chunks:[]};
    if(hasAudio(pcm)) {
      if(!transcribe) {
        postMessage({status:'Loading English transcription model…'});
        transcribe=await getTranscriber();
      }
      postMessage({status:progress});
      const output=await transcribe(Float32Array.from(pcm,n=>n/32768),{
        chunk_length_s:28,stride_length_s:4,return_timestamps:true,
      });
      part.text=output.text.trim();
      part.chunks=(output.chunks||[]).filter(chunk=>chunk.text.trim()).map(chunk=>({
        start:part.start+(chunk.timestamp?.[0]??0),
        text:chunk.text.trim(),
      }));
    }
    parts.push(part);
    await save(draft,{parts});
  }
  postMessage({status:'Organizing study notes…'});
  await save(info,{parts,...createStudyNotes(parts),version:3,complete:true});
  await directory.removeEntry(id+'.draft').catch(()=>{});
  postMessage({done:true});
}
onmessage=async ({data})=>{
  try {
    if(data.open) {
      wav=await data.open.createSyncAccessHandle();
      checkpoint(); postMessage({ready:true});
    } else if(data instanceof Int16Array) {
      writeAll(data,44+bytes); bytes+=data.byteLength; checkpoint();
      let energy=0;
      for(const sample of data)energy+=sample*sample;
      const rms=Math.sqrt(energy/data.length)/32768;
      const level=Math.max(0,Math.min(100,(20*Math.log10(rms)+60)*100/60));
      postMessage({seconds:bytes/(2*RATE),level});
    } else if(data==='end') {
      wav.close(); wav=null; postMessage({saved:true});
    } else if(data.notes) await notes(data.directory,data.notes);
  } catch(error) {
    if(wav) {try{wav.close();}catch{} wav=null;}
    postMessage({error:error.message || String(error)});
  }
};
