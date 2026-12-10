(() => {
  const el=id=>document.getElementById(id);
  const status=text=>{el('lecture-status').textContent=text;};
  const clock=s=>[Math.floor(s/60),String(Math.floor(s%60)).padStart(2,'0')].join(':');
  let account='', directory=null, session=null, run=0, jobs=new Map(), preview='';
  let recovery=null, exportFolder=null, selection=0;
  function controls(){
    el('lecture-name').disabled=!!session;
    el('lecture-start').disabled=!directory || !!session;
    el('lecture-stop').disabled=!session?.capturing || session.stopping;
    el('nav-recorder').textContent=session?.capturing?'● recorder (recording)':'recorder';
  }
  async function folder(name){
    const root=await navigator.storage.getDirectory();
    const lectures=await root.getDirectoryHandle('Lectures',{create:true});
    return lectures.getDirectoryHandle(encodeURIComponent(name),{create:true});
  }
  function resetPreview(){
    el('lecture-detail').replaceChildren();
    delete el('lecture-detail').dataset.id;
    if(preview) URL.revokeObjectURL(preview);
    preview='';
  }
  async function onAccount(user){
    const version=++run;selection++;
    if(session) stop();
    recovery=null; exportFolder=null; el('lecture-folder').textContent='Choose audio folder';
    for(const job of jobs.values())job.cancelJob?.();
    jobs.clear(); directory=null; account=user?.name||''; resetPreview();
    el('lecture-list').replaceChildren(); el('lecture-name').value=''; el('lecture-time').textContent='0:00'; controls(); status('');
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
  function appendText(parent,tag,text){
    const node=document.createElement(tag);
    node.textContent=text; parent.append(node); return node;
  }
  function readName(dir,id){
    return dir.getFileHandle(id+'.name').then(async handle=>(await (await handle.getFile()).text()).trim()).catch(()=>'');
  }
  function lectureDate(id){
    return new Date(Number(id.split('-')[0])).toLocaleString();
  }
  async function analyze(dir,id,upgrade=false){
    if(dir!==directory || jobs.has(id))return;
    await navigator.locks.request(lockKey(id),{ifAvailable:true},async lock=>{
      if(!lock || dir!==directory || ((await metadata(dir,id)).complete && !upgrade))return;
      const job={};
      jobs.set(id,job);
      await navigator.locks.request('lecture-transcription',async ()=>{
        if(dir!==directory)return;
        const worker=new Worker('lecture-worker.js?v=3',{type:'module'});
        const result=await new Promise(resolve=>{
          worker.onmessage=({data})=>{
            if(data.status && dir===directory && !session)status(data.status);
            if(data.done || data.error)resolve(data);
          };
          worker.onerror=e=>resolve({error:e.message});
          worker.onmessageerror=()=>resolve({error:'Could not read the recording.'});
          job.cancelJob=()=>{worker.terminate();resolve({cancelled:true});};
          worker.postMessage({notes:id,directory:dir});
        });
        worker.terminate();
        if(dir!==directory || result.cancelled)return;
        if(!session)status(result.error?'Audio saved. Notes could not finish. Use the notes button to retry.':'Lecture notes ready.');
        if(!result.error && el('lecture-detail').dataset.id===id)await show(dir,id,true);
      }).finally(()=>{if(jobs.get(id)===job)jobs.delete(id);});
    });
  }
  function seekButton(player,start){
    const seek=button(clock(start),()=>{player.currentTime=start;return player.play();});
    seek.className='lecture-seek';
    seek.setAttribute('aria-label','Play from '+clock(start));return seek;
  }
  function noteList(parent,player,title,points){
    if(!points?.length)return;
    appendText(parent,'h4',title);
    const ul=document.createElement('ul'); parent.append(ul);
    for(const point of points){
      const item=document.createElement('li');ul.append(item);
      if(typeof point==='string'){item.textContent=point;continue;}
      item.append(seekButton(player,point.start),document.createTextNode(point.text));
    }
  }
  function studyText(info,title){
    const line=point=>typeof point==='string'?point:'['+clock(point.start)+'] '+point.text;
    return [title,'Lecture notes',
      ...(info.highlights?.length?['Overview',...info.highlights.map(line)]:[]),
      ...info.sections.flatMap(section=>[clock(section.start)+' · '+section.title,...section.points.map(line)]),
      ...(info.concepts?.length?['Terms and definitions',...info.concepts.map(item=>item.term+' — '+item.meaning)]:[]),
      ...(info.reminders?.length?['Class reminders',...info.reminders.map(line)]:[]),
    ].join('\n');
  }
  async function show(dir,id,preserve=false){
    const version=++selection;
    const detail=el('lecture-detail');
    const audio=await (await dir.getFileHandle(id+'.wav')).getFile();
    const [info,name]=await Promise.all([metadata(dir,id),readName(dir,id)]);
    if(dir!==directory || version!==selection)return;
    const previous=preserve?detail.querySelector('audio'):null;
    const position=previous?.currentTime||0;
    const playing=previous && !previous.paused;
    resetPreview();
    detail.dataset.id=id;
    const title=name||lectureDate(id);
    appendText(detail,'h3',title);
    const player=document.createElement('audio');player.controls=true;preview=URL.createObjectURL(audio);player.src=preview;
    if(previous){
      player.addEventListener('loadedmetadata',()=>{
        player.currentTime=position;
        if(playing)player.play().catch(()=>{});
      },{once:true});
    }
    const actions=document.createElement('div');actions.className='lecture-actions';
    const download=document.createElement('a');download.className='pc-action';download.textContent='Download WAV';download.href=preview;download.download=id+'.wav';
    detail.append(player,actions); actions.append(download);
    if(!info.complete){actions.append(button('Prepare notes',()=>analyze(dir,id)));return;}
    if(!info.version)actions.append(button('Upgrade notes',()=>analyze(dir,id,true)));
    if(info.sections.length)actions.append(button('Copy notes',async()=>{
      await navigator.clipboard.writeText(studyText(info,title));
      status('Notes copied.');
    }));
    const notes=document.createElement('div');notes.className='lecture-notes';detail.append(notes);
    appendText(notes,'h3','Lecture notes');
    if(!info.sections.length)appendText(notes,'p','No speech was detected.');
    if(info.sections.length>1)noteList(notes,player,'Overview',info.highlights);
    for(const section of info.sections){
      const chapter=document.createElement('section');chapter.className='lecture-chapter';notes.append(chapter);
      const h=appendText(chapter,'h4',section.title);
      h.prepend(seekButton(player,section.start));
      const list=document.createElement('ul');chapter.append(list);
      for(const point of section.points){
        const li=appendText(list,'li',point.text||point);
        if(typeof point!=='string' && point.start!==section.start)li.prepend(seekButton(player,point.start));
      }
    }
    if(info.concepts?.length){
      const review=document.createElement('details');review.className='lecture-chapter';notes.append(review);
      appendText(review,'summary','Review terms ('+info.concepts.length+')');
      for(const item of info.concepts){
        const card=document.createElement('details');review.append(card);
        appendText(card,'summary',item.term);
        appendText(card,'p',item.meaning).prepend(seekButton(player,item.start));
      }
    }
    noteList(notes,player,'Class reminders',info.reminders);
    const transcript=document.createElement('details');transcript.className='lecture-chapter';detail.append(transcript);
    appendText(transcript,'summary','Full transcript');
    let rendered=false;
    transcript.addEventListener('toggle',()=>{
      if(!transcript.open || rendered)return;
      rendered=true;
      const query=document.createElement('input');query.type='search';query.placeholder='Find in transcript';query.setAttribute('aria-label','Find in transcript');
      transcript.append(query);
      const entries=info.parts.flatMap(part=>part.chunks?.length?part.chunks:[part]).filter(part=>part.text).map(part=>{
        const text=appendText(transcript,'p',part.text);
        text.prepend(seekButton(player,part.start));
        return {text,search:part.text.toLowerCase()};
      });
      query.oninput=()=>{const needle=query.value.trim().toLowerCase();for(const item of entries)item.text.hidden=!item.search.includes(needle);};
    });
  }
  async function list(){
    const dir=directory;if(!dir)return;
    const ids=[];
    for await(const name of dir.keys())if(name.endsWith('.wav') && name!==session?.id+'.wav')ids.push(name.slice(0,-4));
    const labels=await Promise.all(ids.sort().reverse().map(id=>readName(dir,id)));
    if(dir!==directory)return;
    el('lecture-list').replaceChildren(...ids.map((id,index)=>{
      const entry=button(labels[index]||lectureDate(id),()=>show(dir,id));
      if(labels[index])appendText(entry,'small',lectureDate(id));
      return entry;
    }));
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
    s.worker?.terminate();s.unlock?.();clearTimeout(s.stopTimeout);
    el('lecture-level').value=0;
    if(session===s)session=null;
    controls();
  }
  function fail(s,message){
    cleanup(s);
    if(s.dir===directory){status(message);list().catch(()=>{});}
  }
  async function start(){
    if(session||!directory)return;
    const s=session={dir:directory,exportFolder,name:el('lecture-name').value.trim(),id:Date.now()+'-'+crypto.randomUUID()};controls();
    try{
      status('Opening microphone…');
      navigator.storage.persist?.().catch(()=>{});
      s.stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,autoGainControl:{ideal:true},noiseSuppression:{ideal:true}}});
      if(session!==s){s.stream.getTracks().forEach(t=>t.stop());return;}
      s.ctx=new AudioContext({sampleRate:16000});
      await s.ctx.resume();
      await s.ctx.audioWorklet.addModule('lecture-mic.js');
      if(session!==s)return;
      await new Promise(resolve=>navigator.locks.request(lockKey(s.id),()=>new Promise(release=>{s.unlock=release;resolve();})));
      if(session!==s){s.unlock();return;}
      const file=await s.dir.getFileHandle(s.id+'.wav',{create:true});
      await saveName(s);
      if(session!==s)return;
      s.worker=new Worker('lecture-worker.js?v=3',{type:'module'});
      s.worker.onerror=e=>fail(s,e.message||'Audio storage failed.');
      s.worker.onmessage=({data})=>{
        if(data.seconds!==undefined){
          el('lecture-time').textContent=clock(data.seconds);
          el('lecture-level').value=data.level;
        }
        if(data.error){fail(s,'Recording interrupted. '+data.error);return;}
        if(data.ready){
          s.node=new AudioWorkletNode(s.ctx,'lecture-microphone');
          s.node.port.onmessage=({data:block})=>{
            if(block==='end') finishCapture(s);
            else if(!s.finishing) s.worker.postMessage(block,[block.buffer]);
          };
          s.source=s.ctx.createMediaStreamSource(s.stream);
          s.source.connect(s.node);s.node.connect(s.ctx.destination);
          s.capturing=true;controls();
          el('lecture-time').textContent='0:00';
          status('Recording. You can switch tabs.');
          const track=s.stream.getAudioTracks()[0];
          track.onmute=()=>{if(!s.stopping)status('Microphone interrupted. Waiting for audio…');};
          track.onunmute=()=>{if(!s.stopping)status('Recording. Microphone restored.');};
          track.onended=()=>{s.interrupted=true;stop();};
        }
        if(data.saved){
          cleanup(s);
          if(s.dir!==directory)return;
          el('lecture-name').value='';
          status(s.interrupted?'Microphone disconnected. Captured audio saved.':'Recording saved.');
          if(s.exportFolder)copyAudio(s).catch(()=>{el('lecture-folder').textContent='Folder copy failed · use Download WAV';});
          finish(s).catch(e=>status(e.message));
        }
      };
      s.worker.postMessage({open:file});
    }catch(e){fail(s,e.name==='NotAllowedError'?'Microphone access was denied. Allow it in your browser and try again.':e.message);}
  }
  async function saveName(s){
    if(s.name){
      try{
        const handle=await s.dir.getFileHandle(s.id+'.name',{create:true});
        const writer=await handle.createWritable();
        await writer.write(s.name);await writer.close();
      }catch{}
    }
  }
  async function finish(s){
    if(s.dir!==directory)return;
    await list();
    await show(s.dir,s.id);
    await analyze(s.dir,s.id);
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
  function finishCapture(s){
    if(session!==s || s.finishing)return;
    s.finishing=true;
    clearTimeout(s.stopTimeout);
    s.worker.postMessage('end');
  }
  function stop(){
    const s=session;if(!s || s.stopping)return;
    if(!s.capturing){cleanup(s);return;}
    s.stopping=true;controls();status('Saving recording…');
    s.node.port.postMessage('stop');
    // Suspended audio graphs may never acknowledge the final flush.
    s.stopTimeout=setTimeout(()=>finishCapture(s),2500);
  }
  window.addEventListener('beforeunload',e=>{if(session){e.preventDefault();e.returnValue='';}});
  el('logout-btn').addEventListener('click',e=>{
    if(session && e.isTrusted){e.stopImmediatePropagation();alert('Click Stop in Audio recorder before signing out.');}
  },true);
  el('lecture-start').onclick=start;el('lecture-stop').onclick=stop;
  window.NodeLectures={onAccount,onNavigate(which){if(which==='recorder')library().catch(e=>status(e.message));}};
})();
