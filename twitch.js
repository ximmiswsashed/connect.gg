(() => {
  const get = id => document.getElementById('twitch-' + id);
  const area = get('area');
  if (!area) return;
  const embed = get('embed');
  const channelPattern = /^[a-z0-9_]{1,25}$/i;
  const clipPattern = /^[a-z0-9_-]{1,150}$/i;
  let active = false, loaded = false, requestId = 0, playerId = 0;
  let selected = null, mounted = false, scriptPromise, watchLauncher = null;

  function target(value, allowName = false) {
    const channel = value.toLowerCase();
    if (allowName && channelPattern.test(channel)) return {kind:'channel', id:channel, url:'https://www.twitch.tv/'+channel};
    let url;
    try { url = new URL(/^https?:\/\//i.test(value) ? value : 'https://'+value); }
    catch (_) { return null; }
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    const parts = url.pathname.split('/').filter(Boolean);
    if (url.hostname === 'clips.twitch.tv' && parts.length === 1 && clipPattern.test(parts[0])) {
      return {kind:'clip',id:parts[0],url:'https://clips.twitch.tv/'+parts[0]};
    }
    if (!['twitch.tv','www.twitch.tv','m.twitch.tv'].includes(url.hostname)) return null;
    if (parts.length === 2 && parts[0] === 'videos' && /^\d{1,20}$/.test(parts[1])) {
      return {kind:'video',id:parts[1],url:'https://www.twitch.tv/videos/'+parts[1]};
    }
    if (parts.length === 3 && channelPattern.test(parts[0]) && parts[1] === 'clip' && clipPattern.test(parts[2])) {
      return {kind:'clip',id:parts[2],url:'https://clips.twitch.tv/'+parts[2]};
    }
    if (parts.length === 1 && !['directory','downloads','settings','search','login','signup','subscriptions','videos','inventory','about'].includes(parts[0].toLowerCase())) {
      return target(parts[0],true);
    }
    return null;
  }

  function status(id, message) {
    const node = get(id);
    node.textContent = message;
    node.hidden = !message;
  }

  function loadEmbed() {
    if (window.Twitch?.Embed) return Promise.resolve();
    if (scriptPromise) return scriptPromise;
    scriptPromise = new Promise((resolve,reject) => {
      const script = document.createElement('script');
      script.src = 'https://embed.twitch.tv/embed/v1.js';
      const failed = () => {
        clearTimeout(timer);
        script.remove();
        scriptPromise = null;
        reject(new Error('Twitch player didn’t load. Try Open on Twitch.'));
      };
      const timer = setTimeout(failed,8000);
      script.onload = () => {
        if (!window.Twitch?.Embed) return failed();
        clearTimeout(timer);
        resolve();
      };
      script.onerror = failed;
      document.head.append(script);
    });
    return scriptPromise;
  }

  function clearEmbed() {
    playerId++;
    mounted = false;
    embed.replaceChildren();
  }

  async function mount() {
    if (!active || !selected || mounted) return;
    if (embed.clientWidth < 400) {
      status('player-status','Open on Twitch to watch on this screen size.');
      return;
    }
    if (!location.hostname) {
      status('player-status','Open this page on its website to use the Twitch player.');
      return;
    }
    mounted = true;
    const version = playerId;
    const {kind,id} = selected;
    status('player-status','');
    if (kind === 'clip') {
      const frame = document.createElement('iframe');
      frame.title = 'Twitch clip';
      frame.allowFullscreen = true;
      frame.src = 'https://clips.twitch.tv/embed?'+new URLSearchParams({clip:id,parent:location.hostname,autoplay:'false'});
      embed.append(frame);
      return;
    }
    status('player-status','Loading Twitch player…');
    try {
      await loadEmbed();
      if (version !== playerId || !active) return;
      const media = kind === 'channel' ? {channel:id,layout:'video-with-chat'} : {video:id,layout:'video'};
      new window.Twitch.Embed(embed.id,{...media,width:'100%',height:'100%',parent:[location.hostname],theme:'dark',autoplay:false});
      status('player-status','');
    } catch (error) {
      if (version !== playerId) return;
      mounted = false;
      status('player-status',error.message || 'Try Open on Twitch to watch.');
    }
  }

  function watch(item, title) {
    if (!item) return;
    watchLauncher = document.activeElement;
    clearEmbed();
    selected = item;
    get('watch-title').textContent = title || (item.kind === 'channel' ? item.id : item.kind === 'clip' ? 'Twitch clip' : 'Past broadcast');
    get('open').href = item.url;
    get('watch').hidden = false;
    get('watch-title').focus({preventScroll:true});
    mount();
    get('watch').scrollIntoView({block:'start'});
  }

  function cover(value) {
    if (typeof value !== 'string') return '';
    try {
      const url = new URL(value.replace(/\{width\}/g,'640').replace(/\{height\}/g,'360'));
      return url.protocol === 'https:' && /(^|\.)jtvnw\.net$/i.test(url.hostname) ? url.href : '';
    } catch (_) { return ''; }
  }

  function card({title,subtitle,image,click,live=false}) {
    const button = document.createElement('button');
    button.className = 'tw-card';
    button.type = 'button';
    const media = document.createElement('span');
    media.className = 'tw-cover';
    const src = cover(image);
    if (src) {
      const img = document.createElement('img');
      img.alt = '';img.src = src;img.loading = 'lazy';
      media.append(img);
    }
    if (live) {
      const badge = document.createElement('span');
      badge.className = 'tw-live';badge.textContent = 'Live';
      media.append(badge);
    }
    const name = document.createElement('strong');
    name.textContent = title;
    button.append(media,name);
    if (subtitle) {
      const detail = document.createElement('small');
      detail.textContent = subtitle;button.append(detail);
    }
    button.addEventListener('click',click);
    return button;
  }

  async function browse(action='home', data={}, label='Live now') {
    const version = ++requestId;
    const home = action === 'home' && !data.category;
    get('home').textContent = home ? 'Refresh live channels' : 'All live channels';
    get('browse-title').textContent = label;
    get('streams').replaceChildren();
    get('feature').hidden = true;
    status('status','Loading live channels…');
    try {
      const response = await window.ConnectPortal.request('/api/twitch/'+action,data);
      if (version !== requestId) return;
      if (!response.configured) {
        status('status','Live browsing needs Twitch app setup on the home PC. You can still open a channel or Twitch link.');
        return;
      }
      const rows = response.streams.filter(row => typeof row.login === 'string' && channelPattern.test(row.login));
      const streamCard = row => {
        const viewers = Number.isFinite(row.viewers) ? row.viewers.toLocaleString()+' watching' : '';
        return card({title:row.title || row.name || row.login,subtitle:[row.name || row.login,row.category,viewers].filter(Boolean).join(' · '),
          image:row.image,live:true,click:()=>watch(target(row.login,true),row.name)});
      };
      if (home && rows.length) {
        get('feature').replaceChildren(streamCard(rows.shift()));
        get('feature').hidden = false;
      }
      get('streams').replaceChildren(...rows.map(streamCard));
      if (home) {
        get('category-list').replaceChildren(...response.categories.map(row => card({
          title:row.name,image:row.image?.replace('{width}','285').replace('{height}','380'),
          click:()=>{
            browse('home',{category:row.id},row.name);
            get('browse-title').focus();
          }
        })));
        get('categories').hidden = !response.categories.length;
      }
      status('status',rows.length||!get('feature').hidden?'':'No live channels found. Try another search or open a channel directly.');
    } catch (error) {
      if (version === requestId) status('status',error.status===404
        ? 'Update Desktop 1 to enable Twitch browsing. You can still open a channel or Twitch link.'
        : error.message);
    }
  }

  get('form').addEventListener('submit',event => {
    event.preventDefault();
    const value = get('query').value.trim();
    if (!value) return;
    const open = event.submitter?.value === 'open';
    const link = target(value,open);
    if (link) {status('status','');watch(link);return;}
    if (open || /^https?:\/\//i.test(value)) {
      status('status','Enter a Twitch channel name or a valid Twitch link.');
      return;
    }
    browse('search',{query:value.slice(0,100)},'Search results');
  });
  get('close').addEventListener('click',()=>{
    clearEmbed();selected = null;get('watch').hidden = true;
    if(watchLauncher?.isConnected && watchLauncher.getClientRects().length)watchLauncher.focus();
    else get('query').focus();
    watchLauncher = null;
  });
  get('home').addEventListener('click',()=>browse());
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => {
    if (!active || !selected) return;
    if (embed.clientWidth < 400 && mounted) clearEmbed();
    if (embed.clientWidth < 400) status('player-status','Open on Twitch to watch on this screen size.');
    else if (!mounted) mount();
  }).observe(embed);
  window.NodeTwitch = {
    reset() {
      requestId++;active = false;loaded = false;selected = null;watchLauncher = null;clearEmbed();
      get('watch').hidden = true;get('categories').hidden = true;get('feature').hidden = true;
      get('query').value = '';get('streams').replaceChildren();get('category-list').replaceChildren();get('feature').replaceChildren();
      status('status','');status('player-status','');
    },
    onNavigate(which) {
      active = which === 'twitch';
      if (!active) {if(mounted)clearEmbed();return;}
      if (!loaded) {loaded = true;browse();}
      if (selected) mount();
    }
  };
})();
