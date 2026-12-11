/* Official YouTube playback; private per-account progress, shared server search. */
window.NodeYouTube = (() => {
  const el = id => document.getElementById(id);
  const area=el('youtube-area'),stage=el('youtube-stage'),results=el('youtube-results');
  const error=el('youtube-error');
  const searchButton=el('youtube-search'),more=el('youtube-more'),toolbarToggle=el('youtube-toolbar-toggle');
  let account=null,epoch=0,active=false,history=[],current=null,yt=null,playerVersion=0;
  let lastQuery='',nextPage='',loading=false,searchVersion=0,apiPromise=null,ready=false,showingHistory=false;
  let browseMode='home',shortItems=[],searchItems=[],shortIndex=-1,explicitBrowse=false;
  let timer=null,lastSync=0,pending=new Map(),syncBusy=false,resumeTarget=null,resumeDeadline=0;
  let playerTimeout=null,watchingShort=false;
  let unavailable=null,playbackDetails=null;
  let homeSearchFallback=false;
  let englishOnly=true,historyVersion=0;
  let subscriptions=null, subscriptionBusy=false;
  let channel=null,creatorItems=[],channelReturn=null;
  const categoryIds=new Map([['gaming','20'],['rainbow six siege','20'],['music','10'],
    ['educational tutorials','27'],['technology','28'],['science','28']]);
  const searchType=()=>el('youtube-search-type')?.value==='creators'?'creators':'videos';
  const validId=id=>/^[A-Za-z0-9_-]{11}$/.test(id||'');
  const validChannel=id=>/^UC[A-Za-z0-9_-]{22}$/.test(id||'');
  const uploadDate=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T/.test(value)&&Number.isFinite(Date.parse(value))?new Date(value):null;
  function creatorLink(link,item){
    link.textContent=item.channel;link.target='_blank';link.rel='noopener noreferrer';
    link.href=validChannel(item.channelId)?'https://www.youtube.com/channel/'+item.channelId:'https://www.youtube.com/results?search_query='+encodeURIComponent(item.channel||'');
    link.setAttribute('aria-label','Browse '+item.channel+' channel');
    link.onclick=event=>{
      if(event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
      event.preventDefault();
      if(validChannel(item.channelId))openChannel({id:item.channelId,name:item.channel});
      else searchFor(item.channel,'creators');
    };
  }
  function publishedLabel(node,value){
    const date=uploadDate(value);node.hidden=!date;
    node.textContent=date?'Uploaded '+date.toLocaleDateString(undefined,{year:'numeric',month:'short',day:'numeric',timeZone:'UTC'}):'';
    node.dateTime=date?date.toISOString():'';
  }
  const api=(action,data={})=>window.ConnectPortal.request('/api/youtube/'+action,data);
  const storageKey=()=>account?'node.youtube.history.v1.'+account.id:null;
  const canResume=item=>item&&(unavailable?.video!==item.video||Date.now()-unavailable.at>=86400000);
  function setUnavailable(value){
    unavailable=value;
    try{
      const key='node.youtube.unavailable.'+account.id;
      if(value)localStorage.setItem(key,JSON.stringify(value));else localStorage.removeItem(key);
    }catch(_){} // The current session also keeps this in memory.
  }
  const showError=message=>{error.textContent=message;error.hidden=!message;};
  const status=message=>{el('youtube-status').textContent=message;};
  const time=value=>{const s=Math.max(0,Math.floor(Number(value)||0));return s>=3600?`${Math.floor(s/3600)}:${String(Math.floor(s/60)%60).padStart(2,'0')}:${String(s%60).padStart(2,'0')}`:`${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`;};
  const clean=item=>item&&validId(item.video)&&Number.isFinite(item.position)&&Number.isFinite(item.duration)&&Number.isFinite(item.updated)&&item.position>=0&&item.duration>=0;
  function persist(){
    if(!account)return;
    try{
      const saved=JSON.parse(localStorage.getItem(storageKey())||'[]');
      const rows=new Map(saved.filter(clean).map(item=>[item.video,item]));
      for(const item of history)rows.set(item.video,item);
      localStorage.setItem(storageKey(),JSON.stringify([...rows.values()].sort((a,b)=>b.updated-a.updated).slice(0,200)));
    }
    catch(_){el('youtube-history-status').textContent='Browser storage is unavailable. Progress will save to your account while connected.';}
  }
  function remember(item){history=[item,...history.filter(row=>row.video!==item.video)].sort((a,b)=>b.updated-a.updated).slice(0,200);persist();}
  function snapshot(){
    if(!account||!current||!ready||!yt)return;
    try{
      const position=yt.getCurrentTime(),duration=yt.getDuration();
      if(!Number.isFinite(position)||!Number.isFinite(duration)||duration<=0)return;
      if(resumeTarget!==null){
        if(Math.abs(position-resumeTarget)>2&&Date.now()<resumeDeadline)return;
        resumeTarget=null;
      }
      if(Math.abs(position-current.position)<.01&&duration===current.duration)return;
      current={...current,position:Math.max(0,Math.min(position,duration)),duration,updated:Date.now()/1000};
      remember(current);pending.set(current.video,{...current});
    }catch(_){} // The player may not yet be ready.
  }
  async function sync(){
    if(syncBusy||!account||!pending.size)return;
    const generation=epoch,owner=account.id;syncBusy=true;lastSync=Date.now();
    try{
      for(const [id,item] of [...pending]){
        if(generation!==epoch||account?.id!==owner)break;
        await api('progress',item);
        if(generation!==epoch)break;
        if(pending.get(id)===item)pending.delete(id);
      }
      if(generation===epoch)el('youtube-history-status').textContent='History is private to your account.';
    }catch(_){if(generation===epoch)el('youtube-history-status').textContent='Saved on this device. Account sync will retry when connected.';}
    finally{if(generation===epoch)syncBusy=false;}
  }
  function pause(){snapshot();sync();try{yt?.pauseVideo();}catch(_){}clearInterval(timer);timer=null;clearTimeout(playerTimeout);playerTimeout=null;}
  function trackProgress(){
    clearInterval(timer);timer=null;
    if(active&&ready&&yt)timer=setInterval(()=>{snapshot();if(Date.now()-lastSync>10000)sync();},1000);
  }
  function showToolbar(show){
    area.classList.toggle('yt-toolbar-collapsed',!show);
    toolbarToggle.setAttribute('aria-expanded',String(show));toolbarToggle.setAttribute('aria-label',show?'Hide YouTube toolbar':'Show YouTube toolbar');
    toolbarToggle.querySelector('path').setAttribute('d',show?'m6 15 6-6 6 6':'m6 9 6 6 6-6');
  }
  toolbarToggle.addEventListener('click',()=>{showToolbar(toolbarToggle.getAttribute('aria-expanded')!=='true');if(!stage.hidden)stage.scrollIntoView({block:'start'});});
  if(typeof ResizeObserver==='function')new ResizeObserver(entries=>{
    const height=entries[0]?.target.getBoundingClientRect().height;
    if(height>0)document.documentElement.style.setProperty('--yt-toolbar-height',`${height}px`);
  }).observe(area.querySelector('.yt-topbar'));
  function loadAPI(){
    if(window.YT?.Player)return Promise.resolve();
    if(apiPromise)return apiPromise;
    apiPromise=new Promise((resolve,reject)=>{
      const previous=window.onYouTubeIframeAPIReady;
      let script=document.querySelector('script[data-node-youtube-api]');
      const create=!script;
      if(create){script=document.createElement('script');script.src='https://www.youtube.com/iframe_api';script.dataset.nodeYoutubeApi='true';}
      const restore=()=>{if(window.onYouTubeIframeAPIReady===loaded)window.onYouTubeIframeAPIReady=previous;};
      const failed=()=>{
        clearTimeout(timeout);restore();apiPromise=null;script.remove();
        reject(new Error('YouTube controls didn’t load. Try Reload player or Open on YouTube.'));
      };
      const loaded=()=>{clearTimeout(timeout);restore();try{previous?.();}finally{resolve();}};
      const timeout=setTimeout(failed,12000);
      window.onYouTubeIframeAPIReady=loaded;
      script.onerror=failed;
      if(create)document.head.append(script);
    });return apiPromise;
  }
  function destroyPlayer(){
    clearTimeout(playerTimeout);playerTimeout=null;
    ready=false;resumeTarget=null;playerVersion++;try{yt?.destroy();}catch(_){}yt=null;
    const frame=document.createElement('iframe');frame.id='youtube-player';frame.title='YouTube video player';frame.src='about:blank';
    frame.allow='accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';frame.allowFullscreen=true;frame.referrerPolicy='strict-origin-when-cross-origin';
    const holder=area.querySelector('.youtube-frame');
    holder.replaceChildren(el('youtube-player-loading'),frame);
    return frame;
  }
  function home(){
    el('youtube-subscriptions').setAttribute('aria-current','false');
    el('youtube-sort-row').hidden=true;
    el('youtube-channel-view').hidden=true;
    el('youtube-player-loading').hidden=true;
    el('youtube-back').textContent='Back to videos';
    more.textContent='Load more videos';
    searchVersion++;loading=false;searchButton.disabled=more.disabled=false;
    area.setAttribute('aria-busy','false');
    pause();destroyPlayer();showToolbar(true);showingHistory=false;el('youtube-history-panel').hidden=true;
    area.classList.remove('yt-watching','yt-menu-collapsed','yt-shorts','yt-history');el('youtube-menu').setAttribute('aria-expanded','true');stage.hidden=true;el('youtube-shorts-panel').hidden=true;
    el('youtube-home').setAttribute('aria-current','page');el('youtube-history').setAttribute('aria-current','false');results.hidden=false;more.hidden=!nextPage;showError('');
    el('youtube-shorts').setAttribute('aria-current','false');
    el('youtube-shorts-navigation').hidden=true;
  }
  async function play(item,userGesture=true,shortVideo=false,retried=false){
    if(!account||!clean(item))return;
    el('youtube-sort-row').hidden=true;
    pause();current={...item};watchingShort=shortVideo;showingHistory=false;el('youtube-history-panel').hidden=true;showError('');
    playerStatus('');
    el('youtube-channel-view').hidden=true;
    el('youtube-back').textContent=browseMode==='channel'?'Back to channel':'Back to videos';
    const loadingCard=el('youtube-player-loading');
    el('youtube-player-preview').src='https://i.ytimg.com/vi/'+item.video+'/hqdefault.jpg';
    loadingCard.hidden=false;
    stage.hidden=false;area.classList.add('yt-watching','yt-menu-collapsed');el('youtube-menu').setAttribute('aria-expanded','false');
    area.classList.toggle('yt-shorts',shortVideo);area.classList.remove('yt-history');el('youtube-shorts-panel').hidden=!shortVideo;
    el('youtube-shorts-navigation').hidden=!shortVideo;
    if(shortVideo){results.hidden=true;more.hidden=true;updateShortControls();}
    el('youtube-video-title').textContent=item.title;creatorLink(el('youtube-video-channel'),item);publishedLabel(el('youtube-video-date'),item.publishedAt);el('youtube-open').href='https://www.youtube.com/watch?v='+item.video;
    const frame=destroyPlayer(),version=playerVersion,generation=epoch;
    playbackDetails={state:'Opening',code:retried?playbackDetails?.code:null};
    el('youtube-copy-details').textContent='Copy playback details';
    el('youtube-details-text').hidden=true;el('youtube-details-text').value='';
    const params=new URLSearchParams({playsinline:'1',enablejsapi:'1',origin:window.location.origin,start:String(Math.floor(item.position))});
    frame.title=item.title;
    frame.src=`https://www.youtube-nocookie.com/embed/${item.video}?${params}`;
    results.hidden=shortVideo;
    if(userGesture){current.updated=Date.now()/1000;remember(current);pending.set(item.video,{...current});sync();}
    stage.scrollIntoView({behavior:'auto',block:'start'});
    try{
      await loadAPI();if(version!==playerVersion||generation!==epoch||!active)return;
      let blocked=false;
      const stillCurrent=()=>!blocked&&version===playerVersion&&generation===epoch;
      const retry=message=>{
        if(!stillCurrent())return;
        clearTimeout(playerTimeout);playerTimeout=null;
        if(active&&!retried){snapshot();play(current,userGesture,shortVideo,true);return;}
        if(active){loadingCard.hidden=true;playerStatus(message);}
      };
      // A slow or backgrounded tab can miss a deadline even when the embed works.
      // Uncover native playback controls without replacing the iframe.
      playerTimeout=setTimeout(()=>{if(active&&stillCurrent())loadingCard.hidden=true;},8000);
      yt=new window.YT.Player(frame,{events:{
        onReady:event=>{
          if(!stillCurrent())return;
          clearTimeout(playerTimeout);playerTimeout=null;
          if(!active){event.target.pauseVideo();return;}
          loadingCard.hidden=true;
          playbackDetails.state='Ready';
          resumeTarget=item.position>0?item.position:null;resumeDeadline=Date.now()+5000;
          if(item.position>0)event.target.seekTo(item.position,true);ready=true;
          if(userGesture&&active){
            event.target.playVideo();
          }else event.target.pauseVideo();
          trackProgress();
        },
        onStateChange:event=>{
          if(!stillCurrent())return;
          playbackDetails.state=({[-1]:'Unstarted',0:'Ended',1:'Playing',2:'Paused',3:'Buffering',5:'Cued'})[event.data]||'Unknown';
          if(event.data===1){
            playbackDetails.code=null;
            if(unavailable?.video===item.video)setUnavailable(null);
          }
          if([0,1,2,5].includes(event?.data)){
            clearTimeout(playerTimeout);playerTimeout=null;
            playerStatus('');
          }
          snapshot();sync();
        },
        onAutoplayBlocked:()=>{
          if(!stillCurrent())return;
          clearTimeout(playerTimeout);playerTimeout=null;
          loadingCard.hidden=true;
          playerStatus('Press Play in the video to start.');
        },
        onError:event=>{
          if(!stillCurrent())return;
          const code=Number(event.data);
          playbackDetails.state='Player error';playbackDetails.code=code;
          if(code===5||code===153){retry('YouTube couldn’t start playback. Try Reload player or Open on YouTube.');return;}
          clearTimeout(playerTimeout);playerTimeout=null;
          loadingCard.hidden=true;
          if([100,101,150,151].includes(code)){
            setUnavailable({video:item.video,at:Date.now()});
            blocked=true;ready=false;clearInterval(timer);timer=null;
          }
          if(code===151){playerStatus('');return;}
          const messages={100:'This video is no longer available.',101:'This video can only play on YouTube.',150:'This video can only play on YouTube.'};
          playerStatus(messages[code]||'This video could not play. Try Reload player or Open on YouTube.');
        }
      }});
    }catch(failure){
      if(version===playerVersion&&generation===epoch&&active){
        playbackDetails.state='Player API unavailable';
        clearTimeout(playerTimeout);playerTimeout=null;
        loadingCard.hidden=true;
        playerStatus(failure.message);
      }
    }
  }
  function playerStatus(message){
    const notice=el('youtube-player-status');
    if(notice){notice.textContent=message;notice.hidden=!message;}
  }
  function card(item,historyCard=false){
    const card=document.createElement('article');card.className='youtube-result';
    const button=document.createElement('button');button.type='button';button.className='youtube-play';button.setAttribute('aria-label',`Play ${item.title}${item.position?' from '+time(item.position):''}`);
    const image=document.createElement('img');image.className='youtube-thumb';image.src=`https://i.ytimg.com/vi/${item.video}/hqdefault.jpg`;image.alt='';image.loading='lazy';
    const thumbnail=document.createElement('span');thumbnail.className='yt-thumbnail';thumbnail.append(image);
    const length=item.live?'Live':item.duration>0?time(item.duration):'';
    if(length){
      const badge=document.createElement('span');badge.className='yt-history-duration';badge.textContent=length;
      thumbnail.append(badge);
      button.setAttribute('aria-label',button.getAttribute('aria-label')+' · '+length);
    }
    const heading=document.createElement('span');heading.className='youtube-result-title';heading.textContent=item.title;
    const channel=document.createElement('a');channel.className='youtube-channel';creatorLink(channel,item);button.append(thumbnail,heading);
    const published=document.createElement('time');published.className='youtube-published';publishedLabel(published,item.publishedAt);card.append(button,channel,published);
    if(historyCard){
      const progress=document.createElement('progress');progress.max=item.duration||1;progress.value=item.position;progress.setAttribute('aria-label','Video progress');
      const detail=document.createElement('span');detail.className='yt-watch-time';detail.textContent=`${time(item.position)}${item.duration?' / '+time(item.duration):''} · ${new Date(item.updated*1000).toLocaleString()}`;card.append(progress,detail);
    }
    button.addEventListener('click',()=>{const saved=history.find(row=>row.video===item.video);play(saved?{...item,...saved,duration:item.duration||saved.duration,channelId:item.channelId||saved.channelId,publishedAt:item.publishedAt||saved.publishedAt}:item);});return card;
  }
  function setAvatar(image,entry){
    const url=typeof entry.avatar==='string'&&/^https:\/\/(?:yt3\.googleusercontent\.com|yt3\.ggpht\.com)\//i.test(entry.avatar)?entry.avatar:'';
    image.hidden=!url;
    if(url)image.src=url;
  }
  function creatorCard(entry){
    const item=document.createElement('button');item.type='button';item.className='yt-creator-card';
    const avatar=document.createElement('img');avatar.alt='';avatar.loading='lazy';
    setAvatar(avatar,entry);
    const copy=document.createElement('span');
    const name=document.createElement('strong');name.textContent=entry.name;
    const detail=document.createElement('small');detail.textContent=entry.handle||entry.description||'';
    copy.append(name,detail);item.append(avatar,copy);
    item.addEventListener('click',()=>openChannel(entry));
    return item;
  }
  function updateSubscribeButton(){
    const button=el('youtube-subscribe');
    const selected=!!subscriptions?.has(channel?.id);
    button.textContent=selected?'Unsubscribe':'Subscribe';
    button.disabled=!channel||!subscriptions||subscriptionBusy;
    button.setAttribute('aria-pressed',String(selected));
  }
  el('youtube-subscribe').addEventListener('click',async()=>{
    if(!channel||!subscriptions||subscriptionBusy)return;
    const generation=epoch,id=channel.id;
    subscriptionBusy=true;updateSubscribeButton();
    try{
      const data=await api('subscribe',{id,enabled:!subscriptions.has(id)});
      if(generation===epoch)subscriptions=new Set(data.channels);
    }catch(err){if(generation===epoch)showError(err.message);}
    finally{if(generation===epoch){subscriptionBusy=false;updateSubscribeButton();}}
  });
  function browseSubscriptions(){
    home();explicitBrowse=true;browseMode='subscriptions';searchItems=[];nextPage='';
    results.replaceChildren();more.hidden=true;
    el('youtube-home').setAttribute('aria-current','false');
    el('youtube-subscriptions').setAttribute('aria-current','page');
    search();
  }
  el('youtube-subscriptions').addEventListener('click',browseSubscriptions);
  function renderChannel(){
    updateSubscribeButton();
    el('youtube-channel-view').hidden=false;
    el('youtube-sort-row').hidden=!stage.hidden;
    el('youtube-channel-title').textContent=channel.name;
    setAvatar(el('youtube-channel-avatar'),channel);
    const handle=el('youtube-channel-handle');
    handle.textContent=channel.handle||'';handle.hidden=!channel.handle;
    const description=el('youtube-channel-description');
    description.textContent=channel.description||'';description.hidden=!channel.description;
    el('youtube-channel-open').href='https://www.youtube.com/channel/'+channel.id;
    el('youtube-home').setAttribute('aria-current','false');
  }
  function openChannel(entry){
    if(!account||!validChannel(entry.id))return;
    if(browseMode!=='channel')channelReturn={mode:browseMode,query:lastQuery};
    if(channel?.id===entry.id&&browseMode==='channel'){
      home();renderChannel();el('youtube-channel-title').focus();return;
    }
    home();explicitBrowse=true;browseMode='channel';channel=entry;searchItems=[];
    results.replaceChildren();nextPage='';more.hidden=true;renderChannel();
    el('youtube-channel-title').focus();search();
  }
  function goBackFromChannel(){
    const previous=channelReturn;channel=null;channelReturn=null;
    if(previous?.mode==='subscriptions')browseSubscriptions();
    else if(previous?.mode==='history')showHistory();
    else if(previous?.mode==='creators'||previous?.mode==='search')searchFor(previous.query,previous.mode==='creators'?'creators':'videos');
    else browseHome();
  }
  function showHistory(){
    home();explicitBrowse=true;browseMode='history';showingHistory=true;area.classList.add('yt-history');more.hidden=true;results.hidden=true;el('youtube-history-panel').hidden=false;
    renderHistory();el('youtube-history').setAttribute('aria-current','page');
    el('youtube-home').setAttribute('aria-current','false');status(`${history.length} recent video${history.length===1?'':'s'}`);el('youtube-history-title').focus();
  }
  function renderHistory(){
    const query=el('youtube-history-filter').value.trim().toLocaleLowerCase();
    const filtered=history.filter(item=>(item.title+' '+item.channel).toLocaleLowerCase().includes(query));
    const groups=new Map(),today=new Date();today.setHours(0,0,0,0);
    const yesterday=new Date(today);yesterday.setDate(yesterday.getDate()-1);
    for(const item of filtered){
      const date=new Date(item.updated*1000),day=new Date(date);day.setHours(0,0,0,0);
      const label=+day===+today?'Today':+day===+yesterday?'Yesterday':date.toLocaleDateString(undefined,{weekday:'long',month:'long',day:'numeric',year:date.getFullYear()!==today.getFullYear()?'numeric':undefined});
      if(!groups.has(label))groups.set(label,[]);groups.get(label).push(item);
    }
    const sections=[];
    for(const [label,items] of groups){
      const section=document.createElement('section');section.className='yt-history-day';
      const heading=document.createElement('h3');heading.textContent=label;section.append(heading);
      for(const item of items){
        const row=document.createElement('article');row.className='yt-history-row';
        const thumbnail=document.createElement('button');thumbnail.type='button';thumbnail.className='yt-history-thumbnail';thumbnail.setAttribute('aria-label','Resume '+item.title+' from '+time(item.position));
        const image=document.createElement('img');image.src=`https://i.ytimg.com/vi/${item.video}/hqdefault.jpg`;image.alt='';image.loading='lazy';
        const progress=document.createElement('progress');progress.max=item.duration||1;progress.value=item.position;progress.setAttribute('aria-label','Video progress');
        const duration=document.createElement('span');duration.className='yt-history-duration';duration.textContent=time(item.duration);thumbnail.append(image);if(item.duration>0)thumbnail.append(duration);thumbnail.append(progress);
        const copy=document.createElement('div');copy.className='yt-history-copy';
        const title=document.createElement('button');title.type='button';title.className='yt-history-video-title';title.textContent=item.title;
        const channel=document.createElement('a');channel.className='youtube-channel';creatorLink(channel,item);
        const detail=document.createElement('p');detail.className='yt-watch-time';detail.textContent=`Watched ${time(item.position)}${item.duration?' of '+time(item.duration):''} · ${new Date(item.updated*1000).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'})}`;
        const published=document.createElement('time');published.className='youtube-published';publishedLabel(published,item.publishedAt);
        for(const button of [thumbnail,title])button.addEventListener('click',()=>play(item));
        copy.append(title,channel,published,detail);row.append(thumbnail,copy);section.append(row);
      }
      sections.push(section);
    }
    el('youtube-history-list').replaceChildren(...sections);el('youtube-history-empty').hidden=filtered.length>0;
    el('youtube-history-empty').textContent=query?'No matching videos in your history.':'Videos you watch will appear here.';
  }
  function updateShortControls(){
    el('youtube-shorts-prev').disabled=shortIndex<=0;
    el('youtube-shorts-next').disabled=loading||(shortIndex>=shortItems.length-1&&!nextPage);
    el('youtube-shorts-position').textContent=shortIndex>=0?`${shortIndex+1} / ${shortItems.length}`:'';
  }
  function openShort(index,userGesture=true){
    if(!shortItems[index])return;shortIndex=index;play(shortItems[index],userGesture,true);
  }
  async function stepShort(direction){
    if(loading)return;
    const index=shortIndex+direction;
    if(index>=shortItems.length&&nextPage)await search(true);
    if(active&&browseMode==='shorts'&&!showingHistory)openShort(index);
  }
  function browseHome(userIntent=true){
    homeSearchFallback=false;
    if(el('youtube-search-type'))el('youtube-search-type').value='videos';
    home();explicitBrowse=!!userIntent;browseMode='home';searchItems=[];lastQuery='';el('youtube-query').value='';nextPage='';results.replaceChildren();more.hidden=true;search();
  }
  function browseShorts(){
    if(el('youtube-search-type'))el('youtube-search-type').value='videos';
    home();explicitBrowse=true;browseMode='shorts';shortItems=[];shortIndex=-1;nextPage='';results.replaceChildren();more.hidden=true;
    area.classList.add('yt-shorts');el('youtube-shorts-panel').hidden=false;el('youtube-home').setAttribute('aria-current','false');el('youtube-shorts').setAttribute('aria-current','page');
    search();
  }
  async function search(append=false){
    if(loading||!account)return;
    const version=++searchVersion,generation=epoch,mode=browseMode;loading=true;searchButton.disabled=more.disabled=true;showError('');status(mode==='subscriptions'?'Loading subscriptions…':mode==='home'?'Loading videos…':mode==='shorts'?'Loading Shorts…':mode==='channel'?'Loading uploads…':mode==='creators'?'Finding creators…':'Searching YouTube…');
    area.setAttribute('aria-busy','true');
    const videoList=['home','channel','search'].includes(mode);
    el('youtube-sort-row').hidden=!videoList||!stage.hidden;
    try{
      const format=mode==='subscriptions'?'videos':mode==='shorts'?'shorts':videoList?(el('youtube-format')?.value||'videos'):'all';
      const options={audioLanguage:englishOnly?'en':'all',q:mode==='shorts'?(lastQuery||'popular'):lastQuery,order:el('youtube-order').value==='date'?'date':'relevance',fresh:!append,shorts:mode==='shorts',format,...(append&&nextPage?{pageToken:nextPage}:{})};
      const categoryId=(mode==='search'||mode==='shorts')&&categoryIds.get(lastQuery.toLowerCase());
      if(categoryId)options.categoryId=categoryId;
      if(videoList&&el('youtube-format-note')){
        const note=el('youtube-format-note');
        note.hidden=format==='all';
        note.textContent='Format filters use video length and shape. Normal shows all matches.';
      }
      let data;
      try{
        const action={home:'feed',creators:'creators',channel:'channel',subscriptions:'subfeed'}[mode]||'search';
        if(mode==='channel'){
          const entry=channel;
          // Older launchers expose uploads but cannot classify their format. Use
          // their filtered search and keep only results belonging to this channel.
          if(!append||!entry.searchFallback)data=await api('channel',{...options,id:entry.id});
          if(version!==searchVersion||generation!==epoch)return;
          if(format!=='all'&&data?.format!==format){
            const metadata=data?.channel||entry;
            if(metadata.id!==entry.id)throw new Error('This channel could not load.');
            const matches=await api('search',{...options,q:metadata.handle||metadata.name});
            data={...matches,channel:{...metadata,searchFallback:true},
              items:(matches.items||[]).filter(item=>item.snippet?.channelId===entry.id)};
          }
        }else if(mode==='home'&&append&&homeSearchFallback){
          data=await api('search',{...options,q:'videos'});
        }else{
          data=await api(action,options);
          if(version!==searchVersion||generation!==epoch)return;
          if(mode==='home'&&((format!=='all'&&data.format!==format)||(options.order==='date'&&data.order!=='date'))){
            homeSearchFallback=true;
            data=await api('search',{...options,q:'videos'});
          }
        }
      }
      catch(failure){
        // Keep browsing usable while an older home launcher is being updated.
        if(mode!=='home'||failure.status!==404||version!==searchVersion||generation!==epoch)throw failure;
        homeSearchFallback=true;
        data=await api('search',{...options,q:'videos'});
      }
      if(version!==searchVersion||generation!==epoch)return;
      if(mode==='creators'){
        for(const item of data.items||[])if(validChannel(item?.id)&&!creatorItems.some(row=>row.id===item.id))creatorItems.push(item);
        results.replaceChildren(...creatorItems.map(creatorCard));
        nextPage=typeof data.nextPageToken==='string'&&data.nextPageToken!==options.pageToken?data.nextPageToken:'';
        more.textContent='Load more creators';more.hidden=!nextPage;
        status(creatorItems.length?'Creators for “'+lastQuery+'”':'No creators found. Try a name or @handle.');
        return;
      }
      if(mode==='channel'){
        if(data.channel?.id!==channel.id)throw new Error('This channel could not load.');
        channel=data.channel;if(stage.hidden)renderChannel();
      }
      if(englishOnly&&data.audioLanguage!=='en')throw new Error('Restart Desktop 1 with the updated PC1 launcher to load English-only videos.');
      if(format!=='all'&&data.format!==format)throw new Error('Run the updated Desktop 1 launcher to use the video format filters.');
      for(const item of data.items||[]){if(!validId(item?.id?.videoId))continue;
        const value={englishAudio:englishOnly,video:item.id.videoId,title:String(item.snippet?.title||'YouTube video'),channel:String(item.snippet?.channelTitle||'YouTube'),channelId:validChannel(item.snippet?.channelId)?item.snippet.channelId:'',publishedAt:uploadDate(item.snippet?.publishedAt)?item.snippet.publishedAt:'',position:0,duration:Number.isFinite(item.duration)&&item.duration>0?item.duration:0,live:item.snippet?.liveBroadcastContent==='live',updated:Date.now()/1000};
        if(mode==='shorts'){if(shortItems.some(row=>row.video===value.video))continue;shortItems.push(value);}
        else {
          const existing=searchItems.findIndex(row=>row.video===value.video);
          if(existing<0)searchItems.push(value);
          else searchItems[existing]={...searchItems[existing],...value};
        }
      }
      if(mode!=='shorts'){
        let displayed=searchItems;
        if(mode==='subscriptions'||options.order==='date'){
          const timestamp=item=>uploadDate(item.publishedAt)?.getTime()??-Infinity;
          displayed=[...searchItems].sort((a,b)=>timestamp(b)-timestamp(a));
        }else if(mode==='search'){
          // Keep provider relevance dominant: freshness can move a video fewer
          // than four places, never promote a distant off-topic result to the top.
          // Sort a copy so pagination cannot repeatedly boost the same video.
          const now=Date.now();
          displayed=searchItems.map((item,index)=>{
            const published=uploadDate(item.publishedAt)?.getTime();
            const age=published&&published<=now?Math.max(0,(now-published)/86400000):Infinity;
            return {item,index,score:index-3.9*Math.pow(2,-age/30)};
          }).sort((a,b)=>a.score-b.score||a.index-b.index).map(row=>row.item);
        }
        results.replaceChildren(...displayed.map(item=>card(item)));
      }
      // Empty/filtered pages may still have a valid following page.
      nextPage=typeof data.nextPageToken==='string'&&data.nextPageToken!==options.pageToken?data.nextPageToken:'';more.hidden=(mode==='shorts'&&shortItems.length>0)||!nextPage;
      if(mode==='search'&&options.order==='date'&&data.order!=='date')showError('Your home launcher needs the sorting update. Run the updated Desktop 1.cmd on your home PC, then search again. Only the loaded videos are sorted for now.');
      if(categoryId&&data.categoryId!==categoryId)showError('Using keyword search until Desktop 1 loads the category update.');
      status(mode==='subscriptions'?(data.subscriptionCount===0?'Subscribe to a creator to see their newest videos here.':results.children.length?'Latest videos from your subscriptions':englishOnly?'No English videos found among recent uploads.':'No videos found among recent uploads.'):mode==='channel'?(results.children.length?'Latest uploads':nextPage?'Load more to see additional uploads.':'No playable uploads found.'):mode==='shorts'?(shortItems.length?'':'No Shorts found. Try another search.'):results.children.length?(mode==='home'?'Fresh videos from YouTube':`${results.children.length} videos for “${lastQuery}”`):nextPage?'No videos on this page. Load more to continue.':'No videos found. Try a different search.');
      if(mode==='shorts'&&shortIndex<0&&shortItems.length)openShort(0,false);
    }catch(failure){if(version===searchVersion&&generation===epoch){showError(failure.message);status('Search did not finish. Submit your search again to retry.');}}
    finally{if(version===searchVersion&&generation===epoch){loading=false;searchButton.disabled=more.disabled=false;area.setAttribute('aria-busy','false');if(mode==='shorts')updateShortControls();}}
  }
  function searchFor(query,kind=searchType()){
    if(!query.trim())return;
    const creator=kind==='creators'||query.trim().startsWith('@');
    const shorts=!creator&&browseMode==='shorts'&&!showingHistory;
    lastQuery=query.trim();el('youtube-query').value=lastQuery;
    if(el('youtube-search-type'))el('youtube-search-type').value=creator?'creators':'videos';
    home();explicitBrowse=true;browseMode=creator?'creators':shorts?'shorts':'search';
    shortItems=[];searchItems=[];creatorItems=[];shortIndex=-1;results.replaceChildren();nextPage='';more.hidden=true;
    if(shorts){area.classList.add('yt-shorts');el('youtube-shorts-panel').hidden=false;el('youtube-shorts').setAttribute('aria-current','page');el('youtube-home').setAttribute('aria-current','false');}
    search();
  }
  el('youtube-form').addEventListener('submit',event=>{event.preventDefault();searchFor(el('youtube-query').value);});
  el('youtube-search-type')?.addEventListener('change',()=>{
    if(el('youtube-query').value.trim())searchFor(el('youtube-query').value);
  });
  el('youtube-channel-back')?.addEventListener('click',goBackFromChannel);
  function loadHistory(){
    const generation=epoch,version=++historyVersion;
    let saved=[];
    try{saved=JSON.parse(localStorage.getItem(storageKey())||'[]').filter(clean).slice(0,200);}catch(_){}
    history=englishOnly?[]:saved;
    api('history',{audioLanguage:englishOnly?'en':'all',localIds:saved.map(item=>item.video)}).then(data=>{
      if(generation!==epoch||version!==historyVersion)return;
      if(englishOnly&&data.audioLanguage!=='en')return;
      const merged=new Map((data.items||[]).filter(clean).map(item=>[item.video,{...item,englishAudio:englishOnly}]));
      const allowed=new Set(data.allowedLocal||[]);
      const local=saved.filter(item=>!englishOnly||allowed.has(item.video)).map(item=>({...item,englishAudio:englishOnly}));
      for(const item of [...local,...history]){if(!merged.has(item.video)||merged.get(item.video).updated<item.updated){merged.set(item.video,item);pending.set(item.video,item);}}
      history=[...merged.values()].sort((a,b)=>b.updated-a.updated).slice(0,200);persist();sync();
      try{localStorage.removeItem('node.youtube.apiKey.v1');}catch(_){}
      if(generation!==epoch||version!==historyVersion)return;
      if(active&&!current&&!explicitBrowse&&!showingHistory&&history.length){
        if(canResume(history[0]))play(history[0],false);
        else if(!loading&&!results.children.length)browseHome(false);
      }
      if(showingHistory)renderHistory();
    }).catch(()=>{if(generation===epoch&&version===historyVersion)el('youtube-history-status').textContent='Account history is offline. Videos saved on this device are still available.';});
  }
  el('youtube-english-only').addEventListener('change',()=>{
    englishOnly=el('youtube-english-only').checked;
    if(!account)return;
    pause();current=null;
    loadHistory();
    if(showingHistory||browseMode==='history')showHistory();
    else if(browseMode==='subscriptions')browseSubscriptions();
    else if(browseMode==='shorts')browseShorts();
    else if(browseMode==='creators')searchFor(lastQuery,'creators');
    else refreshVideoList();
  });
  function refreshVideoList(){
    if(browseMode==='home')browseHome();
    else if(browseMode==='search')searchFor(lastQuery);
    else if(browseMode==='channel'&&channel){
      home();renderChannel();searchItems=[];nextPage='';results.replaceChildren();more.hidden=true;search();
    }
  }
  el('youtube-order').addEventListener('change',refreshVideoList);
  el('youtube-reload')?.addEventListener('click',()=>{
    if(!active||!current||stage.hidden)return;
    snapshot();play(current,false,watchingShort);
  });
  el('youtube-copy-details').addEventListener('click',async()=>{
    if(!active||stage.hidden||!current||!playbackDetails)return;
    const version=playerVersion;
    const report=['Video: https://www.youtube.com/watch?v='+current.video,'Player: '+playbackDetails.state,'YouTube API error: '+(playbackDetails.code??'none reported')].join('\n');
    try{
      await navigator.clipboard.writeText(report);
      if(version===playerVersion)el('youtube-copy-details').textContent='Copied';
    }catch(_){
      if(version!==playerVersion)return;
      const field=el('youtube-details-text');field.value=report;field.hidden=false;field.focus();field.select();
    }
  });
  el('youtube-format')?.addEventListener('change',refreshVideoList);
  for(const id of ['youtube-home','youtube-brand','youtube-all'])el(id).addEventListener('click',browseHome);
  el('youtube-back').addEventListener('click',()=>{
    if(browseMode==='channel'&&channel){home();renderChannel();el('youtube-channel-title').focus();}
    else if(browseMode==='subscriptions')browseSubscriptions();
    else browseHome();
  });
  el('youtube-shorts').addEventListener('click',browseShorts);
  el('youtube-shorts-prev').addEventListener('click',()=>stepShort(-1));el('youtube-shorts-next').addEventListener('click',()=>stepShort(1));
  el('youtube-history-filter').addEventListener('input',renderHistory);
  for(const button of document.querySelectorAll('[data-youtube-query]'))button.addEventListener('click',()=>{
    el('youtube-order').value='date';
    searchFor(button.dataset.youtubeQuery,'videos');
  });
  el('youtube-history').addEventListener('click',showHistory);el('youtube-history-top').addEventListener('click',showHistory);
  el('youtube-menu').addEventListener('click',()=>{const collapsed=area.classList.toggle('yt-menu-collapsed');el('youtube-menu').setAttribute('aria-expanded',String(!collapsed));});
  more.addEventListener('click',()=>{if(nextPage)search(true);});
  document.addEventListener('visibilitychange',()=>{if(document.hidden){snapshot();sync();}});window.addEventListener('pagehide',()=>{snapshot();sync();});
  return {
    onAccount(next){
      englishOnly=true;el('youtube-english-only').checked=true;
      subscriptions=null;subscriptionBusy=false;
      creatorItems=[];channel=null;channelReturn=null;
      el('youtube-channel-view').hidden=true;
      el('youtube-player-loading').hidden=true;
      el('youtube-video-channel').onclick=null;
      if(el('youtube-search-type'))el('youtube-search-type').value='videos';
      el('youtube-order').value='date';el('youtube-sort-row').hidden=true;
      if(el('youtube-format'))el('youtube-format').value='videos';
      if(el('youtube-format-note'))el('youtube-format-note').hidden=true;
      pause();epoch++;account=next?{...next,id:next.id??'name:'+next.name.normalize('NFKC').toLowerCase()}:null;history=[];current=null;pending=new Map();syncBusy=false;lastSync=0;searchVersion++;loading=false;ready=false;
      destroyPlayer();results.replaceChildren();el('youtube-history-list').replaceChildren();el('youtube-query').value='';el('youtube-history-filter').value='';nextPage='';lastQuery='';stage.hidden=true;el('youtube-history-panel').hidden=true;showingHistory=false;browseMode='home';shortItems=[];searchItems=[];shortIndex=-1;explicitBrowse=false;el('youtube-shorts-panel').hidden=true;area.classList.remove('yt-watching','yt-shorts','yt-history');area.setAttribute('aria-busy','false');showError('');
      el('youtube-history-status').textContent='History is private to your account.';searchButton.disabled=more.disabled=false;more.hidden=true;
      el('youtube-shorts-navigation').hidden=true;
      el('youtube-video-title').textContent='';el('youtube-video-channel').textContent='';el('youtube-video-channel').href='https://www.youtube.com/';publishedLabel(el('youtube-video-date'),'');el('youtube-open').href='https://www.youtube.com/';
      unavailable=null;playbackDetails=null;el('youtube-details-text').value='';el('youtube-details-text').hidden=true;
      if(!next)return;
      try{unavailable=JSON.parse(localStorage.getItem('node.youtube.unavailable.'+account.id)||'null');}catch(_){unavailable=null;}
      const generation=epoch;
      api('subscriptions').then(data=>{
        if(generation===epoch){subscriptions=new Set(data.channels||[]);updateSubscribeButton();}
      }).catch(()=>{if(generation===epoch&&browseMode==='channel')showError('Subscriptions are unavailable. Check the Desktop 1 launcher.');});
      loadHistory();
    },
    onNavigate(which){
      const wasActive=active;
      active=which==='youtube';if(!active){pause();ready=false;return;}
      // Recreate a hidden iframe when its view becomes visible again.
      // The old iframe can report ready even after its video surface goes blank.
      if(!stage.hidden&&current){
        if(!wasActive){
          if(canResume(current))play(current,false,watchingShort);
          else browseHome();
        }
        return;
      }
      // Preserve History and search results rather than reopening an old video.
      if(!current&&!showingHistory&&!explicitBrowse&&canResume(history[0]))play(history[0],false);
      else if(!showingHistory&&browseMode==='home'&&!loading)browseHome(false);
    }
  };
})();
