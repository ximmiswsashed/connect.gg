/* Server-authoritative lobby state. The roster stays on the server. */
(() => {
  const el = id => document.getElementById(id);
  const categories = ['Kiss','Marry','Kill'];
  const reels = [...el('kmk-reels').querySelectorAll('.kmk-reel strong')];
  const selects = [...el('kmk-picks').querySelectorAll('select')];
  let active = false, room = null, picks = [0,1,2], busy = false, pending = false;
  let accountVersion = 0, pollTimer, animationTimer, spinKey = '', rolling = false;

  const message = text => { el('kmk-status').textContent = text; };
  const send = (action, data = {}) => window.ConnectPortal.request('/api/kmk/'+action,data);
  const button = (label, click) => {
    const node = document.createElement('button');
    node.type = 'button';
    node.textContent = label;
    node.className = 'pc-action';
    node.addEventListener('click',click);
    return node;
  };
  function controls() {
    el('kmk-create').disabled = busy;
    el('kmk-join-button').disabled = busy;
    el('kmk-leave').disabled = busy;
    el('kmk-roll').disabled = busy || rolling;
    el('kmk-submit').disabled = busy || rolling;
    el('kmk-picks').hidden = !room?.roll?.length || rolling;
  }

  function showPicks() {
    for (let i=0;i<3;i++) selects[i].value = String(picks[i]);
  }

  function spin(names) {
    clearTimeout(animationTimer);
    const animate = active && names.length && !matchMedia('(prefers-reduced-motion: reduce)').matches;
    const grid = el('kmk-reels');
    grid.classList.remove('is-spinning');
    reels.forEach((reel,i) => {reel.textContent = names[i] || '—';});
    if (!animate) {
      rolling = false;
      controls();
      return;
    }
    rolling = true;
    const tick = performance.now();
    void grid.offsetWidth;
    grid.classList.add('is-spinning');
    const advance = () => {
      const elapsed = performance.now()-tick;
      reels.forEach((reel,i) => {
        reel.textContent = elapsed >= 570+i*190 ? names[i] : names[(Math.floor(elapsed/65)+i)%3];
      });
      if (elapsed < 950) animationTimer = setTimeout(advance,65);
      else {
        rolling = false;
        grid.classList.remove('is-spinning');
        controls();
      }
    };
    advance();
    controls();
  }

  function renderPlayers() {
    el('kmk-players').replaceChildren(...room.players.map(player => {
      const card = document.createElement('li');
      const head = document.createElement('div');
      head.className = 'kmk-player-name';
      const name = document.createElement('strong');
      name.textContent = player.name;
      head.append(name);
      if (player.id === room.host) {
        if (room.admin && player.id !== room.me) {
          head.append(button('Host',()=>action('take_host',{player:player.id})));
        } else {
          const badge = document.createElement('span');
          badge.textContent = 'Host';
          head.append(badge);
        }
      }
      if ((room.me === room.host || room.admin) && player.id !== room.me && !player.admin) {
        const kick = button('Remove',()=>action('kick',{player:player.id}));
        kick.setAttribute('aria-label','Remove '+player.name);
        head.append(kick);
      }
      const choice = document.createElement('dl');
      if (player.picks) for (let i=0;i<3;i++) {
        const label = document.createElement('dt'), value = document.createElement('dd');
        label.textContent = categories[i];
        value.textContent = room.roll[player.picks[i]];
        choice.append(label,value);
      }
      else if (room.roll.length) {
        const label = document.createElement('dt');
        label.textContent = 'Choosing…';
        choice.append(label);
      }
      card.append(head,choice);
      return card;
    }));
  }

  function apply(next) {
    const previous = room;
    room = next.left ? null : next;
    el('kmk-entry').hidden = !!room;
    el('kmk-lobby').hidden = !room;
    controls();
    if (!room) {
      clearTimeout(animationTimer);
      spinKey = '';
      rolling = false;
      el('kmk-players').replaceChildren();
      return;
    }
    el('kmk-code').textContent = room.code;
    el('kmk-roll').hidden = room.me !== room.host;
    el('kmk-waiting').hidden = !!room.roll.length || room.me === room.host;
    const key = room.code+':'+room.round;
    if (spinKey !== key) {
      spinKey = key;
      picks = room.players.find(player=>player.id===room.me)?.picks || [0,1,2];
      selects.forEach(select=>select.replaceChildren(...room.roll.map((name,i)=>new Option(name,String(i)))));
      showPicks();
      spin(room.roll);
    }
    if (JSON.stringify(previous) !== JSON.stringify(room))renderPlayers();
  }
  async function action(name, data = {}) {
    if (busy) return;
    busy = true;
    const version = accountVersion;
    controls();
    message('');
    try {
      const next = await send(name,{code:room?.code,round:room?.round,...data});
      if (version !== accountVersion) return;
      apply(next);
      if (name === 'submit') message('Choices saved.');
    } catch (err) {
      if (version === accountVersion) message(err.message);
    } finally {
      if (version === accountVersion) {
        busy = false;
        controls();
      }
    }
  }
  async function poll() {
    if ((!active && (!room || Date.now()-(poll.lastSeen||0)<15000)) || busy || pending) return;
    const version = accountVersion;
    const before = room;
    pending = true;
    try {
      const next = await send('state');
      if (version === accountVersion && !busy && room === before) apply(next);
    } catch (err) {
      if (version === accountVersion && active && !room && !busy) message(err.message);
    } finally {
      if (version === accountVersion) {
        pending = false;
        poll.lastSeen = Date.now();
      }
    }
  }
  el('kmk-create').onclick = () => action('create');
  el('kmk-join').onsubmit = event => {
    event.preventDefault();
    action('join',{code:el('kmk-join-code').value});
  };
  el('kmk-roll').onclick = () => action('roll');
  el('kmk-leave').onclick = () => action('leave');
  el('kmk-code').onclick = async () => {
    try {
      await navigator.clipboard.writeText(room.code);
      message('Lobby code copied.');
    } catch { message('Share code '+room.code+' to invite players.'); }
  };
  el('kmk-picks').onsubmit = event => {event.preventDefault();action('submit',{picks:[...picks]});};
  selects.forEach((select,i)=>select.onchange = () => {
    const next = Number(select.value);
    const other = picks.indexOf(next);
    picks[other] = picks[i];
    picks[i] = next;
    showPicks();
    message('');
  });

  window.NodeKMK = {
    onNavigate(page) {
      active = page === 'kmk';
      if (active) {
        poll();
        if (!pollTimer) pollTimer = setInterval(poll,1500);
      }
    },
    reset() {
      accountVersion++;
      active = busy = pending = false;
      clearInterval(pollTimer);
      pollTimer = null;
      message('');
      el('kmk-join-code').value = '';
      apply({left:true});
    },
  };
})();
