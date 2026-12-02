(() => {
  const el=id=>document.getElementById(id);
  const status=text=>{el('lecture-status').textContent=text;};
  const clock=s=>[Math.floor(s/60),String(Math.floor(s%60)).padStart(2,'0')].join(':');
  let account='', directory=null, session=null, run=0, jobs=new Map(), preview='';
  let recovery=null, exportFolder=null;
  function controls(){
    el('lecture-start').disabled=!directory || !!session;
    el('lecture-stop').disabled=!session?.capturing || session.stopping;
    el('nav-recorder').textContent=session?.capturing?'● Recording':'Audio recorder';
  }
  async function folder(name){
    const root=await navigator.storage.getDirectory();
    const lectures=await root.getDirectoryHandle('Lectures',{create:true});
    return lectures.getDirectoryHandle(encodeURIComponent(name),{create:true});
  }
  function resetPreview(){
    el('lecture-detail').replaceChildren();
    if(preview) URL.revokeObjectURL(preview);
    preview='';
  }
  async function onAccount(user){
    const version=++run;
    if(session) stop();
    recovery=null; exportFolder=null; el('lecture-folder').textContent='Choose audio folder';
    for(const worker of jobs.values()){worker.cancelJob?.();worker.terminate();}
    jobs.clear(); directory=null; account=user?.name||''; resetPreview();
    el('lecture-list').replaceChildren(); controls(); status('');
    if(!account)return;
    try{
      const dir=await folder(account);
      if(version!==run)return;
      directory=dir; controls();
      if(!el('recorder-area').hidden)await library();
    }catch{if(version===run)status('Device storage is unavailable. Open this page in Chrome or Edge with site storage enabled.');}
  }
  function button(label,fn){
    const b=document.createElement('button'); b.type='button'; b.className='pc-action'; b.textContent=label;
    b.onclick=()=>Promise.resolve(fn()).catch(e=>status(e.message)); return b;
  }
  async function metadata(dir,id){
    try{return JSON.parse(await (await (await dir.getFileHandle(id+'.json')).getFile()).text());}catch{return {};}
  }
  const lockKey=id=>'lecture-file-'+id;
  async function analyze(dir,id){
    if(dir!==directory || jobs.has(id))return;
    await navigator.locks.request(lockKey(id),{ifAvailable:true},async lock=>{
      if(!lock || dir!==directory || (await metadata(dir,id)).complete)return;
      const worker=new Worker('lecture-worker.js?v=2',{type:'module'}); jobs.set(id,worker);
      const result=await new Promise(resolve=>{
        worker.onmessage=({data})=>{
          if(data.status && dir===directory)status(data.status);
          if(data.done || data.error)resolve(data);
        };
        worker.onerror=e=>resolve({error:e.message});
        worker.addEventListener('messageerror',()=>resolve({error:'Could not read the recording.'}));
        worker.cancelJob=()=>resolve({cancelled:true});
        worker.postMessage({notes:id,directory:dir});
      });
      worker.terminate(); jobs.delete(id);
      if(dir!==directory || result.cancelled)return;
      status(result.error?'Audio saved. Notes could not finish. '+result.error+' Choose Prepare notes to retry.':'Lecture notes ready.');
      await list();
      if(!result.error && el('lecture-detail').dataset.id===id)await show(dir,id);
    });
  }
  async function show(dir,id){
    const audio=await (await dir.getFileHandle(id+'.wav')).getFile();
    const info=await metadata(dir,id);
    if(dir!==directory)return;
    resetPreview();
    const detail=el('lecture-detail');detail.dataset.id=id;
    const player=document.createElement('audio');player.controls=true;preview=URL.createObjectURL(audio);player.src=preview;
    const download=document.createElement('a');download.className='pc-action';download.textContent='Download WAV';download.href=preview;download.download=id+'.wav';
    detail.append(player,download);
    if(!info.complete){detail.append(button('Prepare notes',()=>analyze(dir,id)));return;}
    const h=document.createElement('h3');h.textContent='Lecture notes';detail.append(h);
    if(!info.sections.length)detail.append('No speech was detected.');
    for(const section of info.sections){
      const heading=document.createElement('h4');heading.textContent=clock(section.start)+'  ·  '+section.title;
      const ul=document.createElement('ul');
      for(const point of section.points){const li=document.createElement('li');li.textContent=point;ul.append(li);}
      detail.append(heading,ul);
    }
    const transcript=document.createElement('details'),label=document.createElement('summary');
    label.textContent='Full transcript';transcript.append(label);
    for(const part of info.parts){if(!part.text)continue;const p=document.createElement('p');p.textContent=clock(part.start)+'  '+part.text;transcript.append(p);}
    detail.append(transcript);
  }
  async function list(){
    const dir=directory;if(!dir)return;
    const ids=[];
    for await(const name of dir.keys())if(name.endsWith('.wav') && name!==session?.id+'.wav')ids.push(name.slice(0,-4));
    if(dir!==directory)return;
    el('lecture-list').replaceChildren(...ids.sort().reverse().map(id=>button(new Date(Number(id.split('-')[0])).toLocaleString(),()=>show(dir,id))));
    if(!ids.length)el('lecture-list').textContent='Your saved lectures will appear here.';
  }
  async function library(){
    await list();
    const dir=directory;
    if(!dir || recovery===dir)return;
    recovery=dir;
    try{
      for await(const name of dir.keys()){
        if(dir!==directory)break;
        if(!name.endsWith('.wav'))continue;
        const id=name.slice(0,-4);
        if(id!==session?.id && !(await metadata(dir,id)).complete)await analyze(dir,id);
      }
    }finally{if(recovery===dir)recovery=null;}
  }
  function cleanup(s){
    s.stream?.getTracks().forEach(track=>track.stop());s.ctx?.close().catch(()=>{});
    s.worker?.terminate();s.unlock?.();clearInterval(s.timer);
    if(session===s)session=null;
    controls();
  }
  function fail(s,message){
    cleanup(s);
    if(s.dir===directory){status(message);list().catch(()=>{});}
  }
  async function start(){
    if(session||!directory)return;
    const s=session={dir:directory,exportFolder,id:Date.now()+'-'+crypto.randomUUID()};controls();
    try{
      status('Opening microphone…');
      s.stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1}});
      if(session!==s){s.stream.getTracks().forEach(t=>t.stop());return;}
      s.ctx=new AudioContext({sampleRate:16000});
      await s.ctx.resume();
      await s.ctx.audioWorklet.addModule('lecture-mic.js');
      if(session!==s)return;
      await new Promise(resolve=>navigator.locks.request(lockKey(s.id),()=>new Promise(release=>{s.unlock=release;resolve();})));
      if(session!==s){s.unlock();return;}
      const file=await s.dir.getFileHandle(s.id+'.wav',{create:true});
      if(session!==s)return;
      s.worker=new Worker('lecture-worker.js?v=2',{type:'module'});
      s.worker.onerror=e=>fail(s,e.message||'Audio storage failed.');
      s.worker.onmessage=({data})=>{
        if(data.error){fail(s,'Recording interrupted. '+data.error);return;}
        if(data.ready){
          s.node=new AudioWorkletNode(s.ctx,'lecture-microphone');
          s.node.port.onmessage=({data:block})=>{
            if(block==='end')s.worker.postMessage('end');
            else s.worker.postMessage(block,[block.buffer]);
          };
          s.source=s.ctx.createMediaStreamSource(s.stream);
          s.source.connect(s.node);s.node.connect(s.ctx.destination);
          s.capturing=true;controls();
          const tick=()=>{el('lecture-time').textContent=clock(s.ctx.currentTime);};
          tick();s.timer=setInterval(tick,1000);
          status('Recording. You can switch tabs.');
          const track=s.stream.getAudioTracks()[0];
          track.onmute=()=>status('Microphone interrupted. Waiting for audio…');
          track.onunmute=()=>status('Recording. Microphone restored.');
          track.onended=()=>{s.interrupted=true;stop();};
        }
        if(data.saved){
          cleanup(s);
          if(s.dir!==directory)return;
          status(s.interrupted?'Microphone disconnected. Captured audio saved.':'Recording saved.');
          if(s.exportFolder)copyAudio(s).catch(()=>{el('lecture-folder').textContent='Folder copy failed · use Download WAV';});
          list().then(()=>show(s.dir,s.id)).then(()=>analyze(s.dir,s.id)).catch(e=>status(e.message));
        }
      };
      s.worker.postMessage({open:file});
    }catch(e){fail(s,e.name==='NotAllowedError'?'Microphone access was denied. Allow it in your browser and try again.':e.message);}
  }
  async function copyAudio(s){
    const audio=await (await s.dir.getFileHandle(s.id+'.wav')).getFile();
    const target=await s.exportFolder.getFileHandle('Lecture-'+s.id+'.wav',{create:true});
    await audio.stream().pipeTo(await target.createWritable());
  }
  const pick=el('lecture-folder');
  pick.hidden=typeof window.showDirectoryPicker!=='function';
  pick.onclick=async()=>{
    try{
      const dir=await window.showDirectoryPicker({mode:'readwrite',id:'lecture-audio'});
      exportFolder=dir;
      if(session)session.exportFolder=dir;
      pick.textContent='Audio folder · '+dir.name;
    }catch(e){if(e.name!=='AbortError')status('Folder access unavailable. Audio still saves in this browser.');}
  };
  function stop(){
    const s=session;if(!s || s.stopping)return;
    if(!s.capturing){cleanup(s);return;}
    s.stopping=true;controls();status('Saving recording…');
    s.node.port.postMessage('stop');
  }
  window.addEventListener('beforeunload',e=>{if(session){e.preventDefault();e.returnValue='';}});
  el('logout-btn').addEventListener('click',e=>{
    if(session && e.isTrusted){e.stopImmediatePropagation();alert('Click Stop in Audio recorder before signing out.');}
  },true);
  el('lecture-start').onclick=start;el('lecture-stop').onclick=stop;
  window.NodeLectures={onAccount,onNavigate(which){if(which==='recorder')library().catch(e=>status(e.message));}};
})();
