/* Node viewer — paired streaming and native pointer control, protocol 2. */
const $ = id => document.getElementById(id);
const blankViewerOption = $('blank-viewer-option');
if (blankViewerOption) blankViewerOption.hidden = window.top !== window.self;

async function openBlankSignIn(name, password, registering) {
  const viewer = window.open('about:blank', '_blank');
  if (!viewer || viewer.closed) return false;
  try {
    viewer.opener = null;
    viewer.document.title = 'Login';
    const frame = viewer.document.createElement('iframe');
    frame.title = 'Node workspace';
    frame.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;border:0';
    frame.allowFullscreen = true;
    frame.src = window.location.href;
    const sourceTab = window;
    const sourceURL = sourceTab.location.href;
    viewer.document.body.append(frame);
    const deadline = Date.now() + 30000;
    let doc;
    while (true) {
      if (viewer.closed) return false;
      doc = frame.contentDocument;
      if (doc?.URL === sourceURL && frame.contentWindow.ConnectPortal &&
          doc.getElementById('account-form')?.dataset.signInReady === 'true') break;
      if (Date.now() >= deadline) throw new Error('Node is still loading in the new tab. Sign in there when it is ready.');
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (registering) doc.getElementById('account-toggle').click();
    doc.getElementById('account-name').value = name;
    doc.getElementById('account-password').value = password;
    let submitted = false;
    doc.addEventListener('node:sign-in-settled', () => { submitted = true; }, {once:true});
    doc.addEventListener('node:sign-in-complete', () => {
      if (sourceTab === sourceTab.top && sourceTab !== viewer) sourceTab.close();
    }, {once:true});
    doc.getElementById('account-form').requestSubmit();
    while (!submitted && !viewer.closed) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (!submitted && registering) {
      throw new Error('The viewer closed during account creation. Sign in here if the account was created, or retry registration.');
    }
    return submitted;
  } catch (error) {
    if (viewer.closed && !registering) return false;
    throw error;
  }
}
if ($('viewer-build')) $('viewer-build').textContent = 'Node';
const accountPage = $('account-page'), accountForm = $('account-form');
const loginPage = $('login-page'), dashPage = $('dashboard-page'), loginForm = $('login-form');
const pairingCodeIn = $('pairing-code'), bridgeUrlIn = $('bridge-url');
const errorMsg = $('error-msg'), loginBtn = $('login-btn'), logoutBtn = $('logout-btn');
const rdpOverlay = $('rdp-overlay'), rdpTitle = $('rdp-title');
const rdpStatusDot = $('rdp-status-dot'), rdpConnStatus = $('rdp-conn-status');
const streamFeed = $('stream-feed'), streamPlaceholder = $('stream-placeholder'), connMessage = $('conn-message');
if(typeof ResizeObserver!=='undefined'){
  new ResizeObserver(entries=>{const height=entries[0].target.getBoundingClientRect().height;if(height>0)rdpOverlay.style.setProperty('--controls-height',height+'px');}).observe($('rdp-info'));
}
const context = streamFeed.getContext('2d', { alpha: false, desynchronized: true });

let pairingCode = '', bridgeUrl = '', remoteSession = null;
let epoch = 0, controlSocket = null, videoSocket = null, controlReady = false, hasFrame = false;
let mediaMode = null;
const viewerBuild = '20261202-resume-v1';
let rtcViewer=null, rtcSound=null, rtcRoute='WebRTC';
const rtcCooldowns=new Map();
const rtcFailures=new Map();
let connectionReport={build:viewerBuild};
function connectionReportText(){
  return JSON.stringify({...connectionReport,transport:mediaMode==='rtc'?rtcRoute:mediaMode==='h264'?'HD':mediaMode,
    browserWebRTC:typeof RTCPeerConnection!=='undefined',viewerWebRTC:typeof window.NodeRTC==='function',
    cooldownRemainingMs:Math.max(0,(rtcCooldowns.get(bridgeUrl)||0)-Date.now()),
    resolution:hasFrame?[streamFeed.width,streamFeed.height]:null,
    inputRttMs:rttMs===null?null:Math.round(rttMs),
    rtc:rtcViewer?.report?.()||connectionReport.rtc||null},null,2);
}
$('connection-report-btn')?.addEventListener('click',async()=>{
  const text=connectionReportText();
  try{
    if(typeof navigator!=='undefined'&&navigator.clipboard?.writeText){
      await navigator.clipboard.writeText(text);
      $('connection-report-btn').title='Connection report copied';return;
    }
  }catch(_){}
  $('connection-report-text').value=text;$('connection-report-panel').hidden=false;
  $('connection-report-text').focus();$('connection-report-text').select();
});
$('connection-report-close')?.addEventListener('click',()=>{$('connection-report-panel').hidden=true;});
let videoBufferMs = null;
let heartbeat = null, watchdog = null, moveTimer = null, pendingMove = null;
let videoReconnectTimer = null, videoRetries = 0, decodeFailures = 0;
let videoAttemptAt = 0;
let resumeGraceUntil = 0, reconnectOnResume = false, videoOnResume = false;
let resumeRtcFailure = null;
let pendingInput = [], lastSentMove = 0, lastFrameAt = 0, lastPongAt = 0;
let sourceGeometry = null, activePointer = null, lastPoint = null;
let sourceViewport = null;
let decoding = false, waitingFrame = null;
let statsAt = 0, painted = 0, receivedBytes = 0, rttMs = null;
const pressedCodes = new Set();
const heldMouseButtons = new Set();
let h264PaintFrame = null, h264PaintRequest = null;
let h264JitterFrames = [], h264NextPaintAt = 0;
let h264JitterCushionUntil = 0;
const computers = {};
const AUTH_NAME = 'grief';
const AUTH_SALT = 'NxwY3859YbHZ5Dce7iv+Ig==';
const SAVED_COMPUTERS = 'tuffyblud.encryptedComputers.v1';
let accountPassword = '', storageKey = null, accountIsAdmin = false, savedComputersKey = SAVED_COMPUTERS;
let selectedPC = 1;
let capturePaused = false, controlNoticeUntil = 0;
let reconnectControlTimer = null, controlRetries = 0, activeMonitor = 1;
let overlayLink = null;
let overlayHeartbeat = null;
let overlayMonitor = 2, overlayStarting = false, inputSamples = false;
let h264Available = false, h264Decoder = null, h264Failed = false;
let h264DecodeErrors = 0;
let videoTargetFps = 60;
let mouseSpeed = 1;
try { const saved = Number(localStorage.getItem('portiq.mouseSpeed.v2')); if (saved >= .1 && saved <= 5) mouseSpeed = saved; } catch (_) {}
function setMouseSpeed(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return;
  mouseSpeed = Math.max(.1, Math.min(5, number));
  $('mouse-speed').value = mouseSpeed;
  $('mouse-speed-value').textContent = mouseSpeed.toFixed(1) + '×';
  try { localStorage.setItem('portiq.mouseSpeed.v2', String(mouseSpeed)); } catch (_) {}
}
setMouseSpeed(mouseSpeed);
$('mouse-speed').addEventListener('input', event => setMouseSpeed(event.target.value));
$('mouse-speed-reset').addEventListener('click', () => setMouseSpeed(1));

let audioSocket=null, audioDecoder=null, audioContext=null, audioGain=null, audioNextAt=0;
let soundLevel=.7, soundBeforeMute=.7, audioRetryTimer=null, audioRetries=0, audioUnavailable=false;
try { const saved=localStorage.getItem('portiq.soundLevel.v1');if(saved!==null){const level=Number(saved);if(level>=0&&level<=1)soundLevel=level;} } catch(_) {}
function setSoundLevel(value) {
  const number=Number(value);if(!Number.isFinite(number))return;
  soundLevel=Math.max(0,Math.min(1,number));
  if(soundLevel>0)soundBeforeMute=soundLevel;
  $('sound-level').value=Math.round(soundLevel*100);
  $('sound-value').textContent=Math.round(soundLevel*100)+'%';
  $('sound-toggle').setAttribute('aria-label',soundLevel?'Mute sound':'Unmute sound');
  $('sound-toggle').title=soundLevel?'Mute sound':'Unmute sound';
  if(audioGain)audioGain.gain.value=soundLevel;
  try{localStorage.setItem('portiq.soundLevel.v1',String(soundLevel));}catch(_){}
  if(remoteSession&&controlReady){
    if(rtcViewer){primeAudio();}
    else if(soundLevel){primeAudio();if(!audioSocket)startAudio(epoch);}
    else stopAudio();
  }
}
function primeAudio() {
  if(typeof AudioContext==='undefined')return;
  try {
    if(!audioContext||audioContext.state==='closed'){
      audioContext=new AudioContext({latencyHint:'interactive'});
    }
    if(!audioGain){
      audioGain=audioContext.createGain();audioGain.gain.value=soundLevel;
      audioGain.connect(audioContext.destination);
    }
    if(audioContext.state==='suspended')audioContext.resume().catch(()=>{});
  }catch(_){}
}
setSoundLevel(soundLevel);
$('sound-level').addEventListener('input',event=>setSoundLevel(Number(event.target.value)/100));
$('sound-toggle').addEventListener('click',()=>{if(audioUnavailable){audioRetries=0;audioUnavailable=false;setSoundLevel(soundLevel||soundBeforeMute);}else setSoundLevel(soundLevel?0:soundBeforeMute);});

function stopAudio() {
  clearTimeout(audioRetryTimer);audioRetryTimer=null;audioRetries=0;audioUnavailable=false;
  audioSocket?.close();audioSocket=null;
  if(audioDecoder&&audioDecoder.state!=='closed')audioDecoder.close();audioDecoder=null;
  audioNextAt=0;
  // Keep the user-activated context across asynchronous pairing and reconnects.
  // Disconnect the old gain so already scheduled audio cannot leak into a new session.
  if(audioGain){audioGain.disconnect();audioGain=null;}
}
function playAudioFrame(frame) {
  try {
    if(!audioContext||audioContext.state!=='running'||!soundLevel)return;
    const now=audioContext.currentTime;
    // Never accumulate delayed audio during a network burst. Dropping a late
    // packet is less disruptive than replaying old sound over live video.
    if(audioNextAt>now+.20)return;
    const buffer=audioContext.createBuffer(frame.numberOfChannels,frame.numberOfFrames,frame.sampleRate);
    for(let channel=0;channel<frame.numberOfChannels;channel++)
      frame.copyTo(buffer.getChannelData(channel),{planeIndex:channel,format:'f32-planar'});
    if(!audioNextAt||audioNextAt<now)audioNextAt=now+.06;
    const source=audioContext.createBufferSource();source.buffer=buffer;source.connect(audioGain);
    source.start(audioNextAt);audioNextAt+=buffer.duration;
  }catch(_){}finally{frame.close();}
}
function startAudio(current) {
  clearTimeout(audioRetryTimer);audioRetryTimer=null;
  if(typeof AudioDecoder==='undefined'||typeof EncodedAudioChunk==='undefined'||typeof AudioContext==='undefined')return;
  primeAudio();
  const socket=audioSocket=makeSocket('/control/audio');socket.binaryType='arraybuffer';
  let sequence=0;
  const active=()=>current===epoch&&audioSocket===socket;
  socket.onopen=()=>{if(active())socket.send(JSON.stringify({type:'auth',session:remoteSession}));else socket.close();};
  socket.onmessage=event=>{
    if(!active())return;
    try{
      if(typeof event.data==='string'){
        const message=JSON.parse(event.data);
        if(message.type==='error'){socket.close();return;}
        if(message.type!=='ready'||message.codec!=='opus')return;
        audioDecoder?.close();audioNextAt=0;sequence=0;
        audioDecoder=new AudioDecoder({output:playAudioFrame,error:()=>socket.close()});
        audioDecoder.configure({codec:'opus',sampleRate:message.sampleRate,numberOfChannels:message.channels});
        return;
      }
      if(!audioDecoder||audioDecoder.state!=='configured')return;
      audioRetries=0;audioUnavailable=false;
      $('sound-value').textContent=Math.round(soundLevel*100)+'%';
      $('sound-toggle').title='Mute sound';$('sound-toggle').setAttribute('aria-label','Mute sound');
      if(audioDecoder.decodeQueueSize>10){audioDecoder.reset();audioDecoder.configure({codec:'opus',sampleRate:48000,numberOfChannels:2});audioNextAt=0;}
      audioDecoder.decode(new EncodedAudioChunk({type:'key',timestamp:sequence++*20000,data:event.data}));
    }catch(_){socket.close();}
  };
  socket.onerror=()=>{};
  socket.onclose=()=>{if(active()){
    audioSocket=null;if(audioDecoder&&audioDecoder.state!=='closed')audioDecoder.close();audioDecoder=null;
    audioUnavailable=true;$('sound-value').textContent='Retry';
    $('sound-toggle').title='Retry sound';$('sound-toggle').setAttribute('aria-label','Retry sound');
    if(soundLevel&&controlReady&&audioRetries<3)audioRetryTimer=setTimeout(()=>{
      audioRetryTimer=null;if(current===epoch&&remoteSession&&controlReady&&soundLevel&&!audioSocket)startAudio(current);
    },2000*2**audioRetries++);
  }};
}

function fromBase64(value) { return Uint8Array.from(atob(value), c => c.charCodeAt(0)); }
function toBase64(value) { return btoa(String.fromCharCode(...new Uint8Array(value))); }
async function deriveAccount(password, name='grief') {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const canonical=name.normalize('NFKC').toLowerCase();
  const salt=canonical==='grief'?fromBase64(AUTH_SALT):new TextEncoder().encode(AUTH_SALT+':'+canonical);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({name:'PBKDF2',salt,iterations:310000,hash:'SHA-256'},material,512));
  const verifier = toBase64(bits.slice(0,32));
  const key = await crypto.subtle.importKey('raw',bits.slice(32),{name:'AES-GCM'},false,['encrypt','decrypt']);
  bits.fill(0);
  return {verifier,key};
}
async function saveComputers() {
  if(!storageKey)return;
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const plaintext=new TextEncoder().encode(JSON.stringify(computers));
  const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv},storageKey,plaintext);
  localStorage.setItem(savedComputersKey,JSON.stringify({iv:toBase64(iv),data:toBase64(ciphertext)}));
}
async function restoreComputers(key) {
  const saved=localStorage.getItem(savedComputersKey);
  if(!saved)return;
  const record=JSON.parse(saved);
  const plaintext=await crypto.subtle.decrypt({name:'AES-GCM',iv:fromBase64(record.iv)},key,fromBase64(record.data));
  const restored=JSON.parse(new TextDecoder().decode(plaintext));
  for(const id of ['1','2'])if(restored[id] && typeof restored[id].url==='string' && typeof restored[id].code==='string')computers[id]=restored[id];
}
accountForm.addEventListener('submit',async event=>{
  event.preventDefault();
  const error=$('account-error');error.textContent='';error.classList.remove('visible');
  const name=$('account-name').value.trim(),password=$('account-password').value;
  const submit=$('account-submit');submit.disabled=true;
  try {
    if (blankViewerOption && !blankViewerOption.hidden && $('blank-viewer').checked) {
      if (await openBlankSignIn(name,password,$('account-password').autocomplete==='new-password')) {
        $('account-password').value='';
        return;
      }
      $('blank-viewer').checked=false;
    }
    const user=await window.ConnectPortal.login(name,password);
    accountIsAdmin=!!user.admin;
    savedComputersKey=user.admin?SAVED_COMPUTERS:SAVED_COMPUTERS+'.'+user.name.normalize('NFKC').toLowerCase();
    const derived=await deriveAccount(password,user.name);
    try { await restoreComputers(derived.key); } catch (_) { /* Keep login usable if old local settings were damaged. */ }
    storageKey=derived.key;accountPassword=user.admin?password:'';
    $('account-password').value='';transitionTo(dashPage);
    document.dispatchEvent(new Event('node:sign-in-complete'));
  } catch(errorValue) {
    error.textContent=errorValue.message+(errorValue.retryAfter?' Try again in '+Math.ceil(errorValue.retryAfter/60)+' minute(s).':'');
    error.classList.add('visible');accountPassword='';storageKey=null;accountIsAdmin=false;
  } finally {
    submit.disabled=false;
    document.dispatchEvent(new Event('node:sign-in-settled'));
  }
});

accountForm.dataset.signInReady='true';

async function startMonitorOverlay() {
  if (overlayStarting) return;
  if (!computers[1] || !computers[2]) {
    showError('Save the connection settings for both desktops before starting an overlay.');
    return;
  }
  if(soundLevel)primeAudio();
  const targetMonitor = Number($('overlay-target').value);
  const sourceMonitor = Number($('overlay-source').value);
  const blackThreshold = Number($('overlay-threshold').value);
  overlayMonitor = targetMonitor;
  overlayStarting = true;
  const start = $('start-monitor-overlay');
  start.disabled = true;
  hideError();
  try {
    await stopMonitorOverlay();
    const host = await bridgeFetch('/control/pair', {...pairRequest(computers[1].code,targetMonitor),media:false},computers[1].url);
    overlayLink = {host:host.session,hostUrl:computers[1].url,sourceUrl:computers[2].url};
    const source = await bridgeFetch('/control/pair', {...pairRequest(computers[2].code,sourceMonitor),media:false},computers[2].url);
    overlayLink.source = source.session;
    await bridgeFetch('/control/overlay',{session:host.session,action:'start',url:computers[2].url,sourceSession:source.session,blackThreshold},computers[1].url);
    $('stop-monitor-overlay').hidden=false;
    overlayHeartbeat=setInterval(async()=>{
      const link=overlayLink;
      if(!link)return;
      try {
        const state=await bridgeFetch('/control/overlay',{session:link.host,action:'status'},link.hostUrl);
        if(state.active===false && overlayLink===link) {
          await stopMonitorOverlay();
          rdpConnStatus.textContent='Overlay stopped. Restart it in Connection settings.';
        }
      } catch (_) { if(overlayLink===link)rdpConnStatus.textContent='Overlay connection interrupted; checking again…'; }
    },10000);
    transitionTo(dashPage);
    await openMonitor(1,targetMonitor);
  } catch(error) { await stopMonitorOverlay(); showError(error.message); }
  finally { overlayStarting=false; start.disabled=false; }
}

async function stopMonitorOverlay() {
  $('stop-monitor-overlay').hidden=true;
  clearInterval(overlayHeartbeat);overlayHeartbeat=null;
  let link=overlayLink; overlayLink=null;
  if(!link && computers[1]) {
    try {
      const paired=await bridgeFetch('/control/pair',{...pairRequest(computers[1].code,overlayMonitor),media:false},computers[1].url);
      link={host:paired.session,hostUrl:computers[1].url};
    }catch(_){return;}
  }
  if(!link)return;
  await bridgeFetch('/control/overlay',{session:link.host,action:'stop'},link.hostUrl).catch(()=>{});
  await bridgeFetch('/control/release',{session:link.host},link.hostUrl).catch(()=>{});
  if(link.source)await bridgeFetch('/control/release',{session:link.source},link.sourceUrl).catch(()=>{});
}

function configurePC(num) {
  selectedPC = num;
  $('pair-pc-title').textContent = 'Desktop ' + num + ' connection settings';
  $('overlay-settings').hidden = num !== 1;
  hideError();
  bridgeUrlIn.value = computers[num]?.url || '';
  pairingCodeIn.value = computers[num]?.code || '';
  transitionTo(loginPage);
}

loginForm.addEventListener('submit', async event => {
  event.preventDefault();
  hideError();
  pairingCode = pairingCodeIn.value.trim();
  if (pairingCode.length < 24) return showError('Enter your home PC pairing code (at least 24 characters).');
  try {
    const url = new URL(bridgeUrlIn.value.trim());
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error();
    bridgeUrl = url.origin;
  } catch (_) {
    return showError('Paste your HTTPS Tailscale Funnel address (or another HTTPS bridge address).');
  }
  const previous = computers[selectedPC];
  computers[selectedPC] = { url: bridgeUrl, code: pairingCode };
  try {
    await saveComputers();
  } catch (_) {
    if (previous) computers[selectedPC] = previous;
    else delete computers[selectedPC];
    return showError('Your browser blocked saving. Allow site storage and use a regular browser window, then try again. Your code is still in this form.');
  }
  pairingCodeIn.value = '';
  transitionTo(dashPage);
});

logoutBtn.addEventListener('click', () => {
  window.ConnectPortal?.logout();
  stopMonitorOverlay();
  closeOverlay();
  pairingCode = bridgeUrl = '';
  for (const key of Object.keys(computers)) delete computers[key];
  accountPassword='';storageKey=null;accountIsAdmin=false;savedComputersKey=SAVED_COMPUTERS;loginForm.reset();accountForm.reset();
  transitionTo(accountPage);
});

function handleDesktopClick(num) {
  const panel = $('monitors-' + num);
  panel.hidden = !panel.hidden;
  $('desktop-' + num + '-btn').setAttribute('aria-expanded', String(!panel.hidden));
}

async function openMonitor(pc, monitor) {
  if (!computers[pc]) return configurePC(pc);
  closeOverlay();
  selectedPC = pc;
  bridgeUrl = computers[pc].url;
  pairingCode = computers[pc].code;
  await openDesktop(monitor);
}

function pairRequest(code,desktop) {
  return accountIsAdmin?{pairingCode:code,desktop,accountName:AUTH_NAME,accountPassword}:{pairingCode:code,desktop};
}

async function bridgeFetch(path, body, base = bridgeUrl, timeoutMs = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(base + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: controller.signal, cache: 'no-store'
    });
    if (!response.ok) {
      if (response.status === 401) throw new Error('Account or pairing code rejected. Check this desktop’s saved pairing code against its launcher; sign in again if your account changed.');
      if (response.status >= 500) {
        const failure = new Error('The tunnel responded, but its home bridge is temporarily unavailable.');
        failure.retryable = true;
        throw failure;
      }
      throw new Error('Bridge returned ' + response.status + '. Check the selected monitor and restart the updated bridge.');
    }
    return await response.json();
  } catch (error) {
    if (error.name === 'AbortError' || error instanceof TypeError) {
      const failure = new Error('Cannot reach ' + base + '. Retrying when the connection returns.');
      failure.retryable = true;
      throw failure;
    }
    throw error;
  } finally { clearTimeout(timer); }
}

async function openDesktop(num) {
  closeOverlay();
  // Create/resume audio inside the monitor click, after teardown. Creating it
  // before closeOverlay used to immediately close the user-activated context.
  if(soundLevel)primeAudio();
  activeMonitor = num;
  const current = epoch, base = bridgeUrl;
  rdpTitle.textContent = 'Desktop ' + selectedPC + ' · Monitor ' + num;
  rdpOverlay.classList.add('active');
  rdpOverlay.classList.remove('info-open');
  $('rdp-info-toggle').setAttribute('aria-expanded','false');
  $('rdp-info-toggle').textContent='▾';
  $('rdp-info-toggle').setAttribute('aria-label','Show controls');
  document.body.classList.add('viewing-desktop');
  showMatrixLoading();
  rdpConnStatus.textContent = 'Pairing…';
  setOverlayState('connecting');
  try {
    const result = await bridgeFetch('/control/pair', pairRequest(pairingCode,num), base);
    if (current !== epoch) {
      bridgeFetch('/control/release', { session: result.session }, base).catch(() => {});
      return;
    }
    remoteSession = result.session;
    inputSamples = result.inputSamples === true;
    if (result.protocol !== 2) {
      throw new Error('Update the home bridge dependencies and restart streamer.py. This viewer needs the 60 FPS bridge.');
    }
    statsAt = performance.now();
    connectionReport={build:viewerBuild,bridgeWebRTC:result.webRTC===true,bridgeTrickleICE:result.trickleICE===true,rtc:rtcFailures.get(base)||null};
    connectSockets(current, result);
  } catch (error) {
    if (current === epoch) {
      if (error.retryable) recoverControl(error.message);
      else failDesktop(error.message);
    }
  }
}

function makeSocket(path) {
  const url = new URL(path, bridgeUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return new WebSocket(url.href);
}

function pingControl(input = controlSocket) {
  if (input?.readyState !== WebSocket.OPEN) return false;
  try {
    input.send(JSON.stringify({type:'ping',t:performance.now()}));
    return true;
  } catch (_) { return false; }
}

function connectSockets(current, pairingResult) {
  if(pairingResult.webRTC&&typeof window.NodeRTC==='function'&&
      typeof RTCPeerConnection!=='undefined'&&(rtcCooldowns.get(bridgeUrl)||0)<Date.now()){
    return connectRTC(current,pairingResult);
  }
  const input = controlSocket = makeSocket('/control/socket');
  const connectStartedAt = performance.now();
  let opened = false, authenticated = false;
  input.onopen = () => {
    if (current !== epoch) return input.close();
    opened = true;
    input.send(JSON.stringify({ type: 'auth', session: remoteSession }));
  };
  input.onmessage = event => {
    if (current !== epoch) return;
    try {
      const message = JSON.parse(event.data);
      if (message.type === 'error') {
        if (authenticated) return recoverControl(message.message);
        return failDesktop(message.message);
      }
      if (message.type === 'input-blocked') {
        clearHeldInput();
        controlNoticeUntil = performance.now()+4000;
        rdpConnStatus.textContent = 'Input blocked by Windows. Run the elevated launcher; approve UAC locally.';
        return;
      }
      if (message.type === 'ready') {
        if (authenticated) return;
        authenticated = true;
        controlReady = true;
        lastPongAt = performance.now();
        if (!videoSocket) startVideo(current);
        if(soundLevel)startAudio(current);
        heartbeat = setInterval(() => pingControl(input), 2000);
        pingControl(input);
      } else if (message.type === 'pong') {
        lastPongAt = performance.now();
        rttMs = Math.max(0, lastPongAt - message.t);
        if(rttMs>90)h264JitterCushionUntil=lastPongAt+10000;
        if(hasFrame) controlRetries=0;
      }
    } catch (_) { failDesktop('The home bridge sent an invalid response. Restart it and reconnect.'); }
  };
  input.onerror = () => {};
  input.onclose = event => {
    if (current !== epoch) return;
    const code = event?.code ?? 'unknown';
    if (!authenticated) {
      const reason = opened
        ? `The control WebSocket opened but closed before authentication (code ${code}). Pairing succeeded. Check the launcher's [Control] error, then reopen this monitor.`
        : `Pairing succeeded, but the control WebSocket could not open (code ${code}). Check the tunnel or network's WebSocket support. Bridge: ${bridgeUrl}. Your saved settings are unchanged.`;
      return recoverControl(reason);
    }
    recoverControl(`Control WebSocket closed (code ${code}).`);
  };
  // A paired session can open video while the independent input socket authenticates.
  startPreferredVideo(current, pairingResult, true);
  watchdog = setInterval(() => {
    if (current !== epoch || document.hidden) return;
    const now = performance.now();
    if (now < resumeGraceUntil) return;
    if (!authenticated && now - connectStartedAt > 12000) {
      const reason = opened
        ? 'The control WebSocket opened, but the bridge did not authenticate it within 12 seconds. Check the launcher window.'
        : 'Pairing succeeded, but opening the control WebSocket timed out. Check the tunnel or network. Your saved settings are unchanged.';
      return recoverControl(reason);
    }
    if (controlReady && now - lastPongAt > 20000) recoverControl('The bridge stopped answering control heartbeats for 20 seconds.');
    else if (!hasFrame && videoAttemptAt && now - videoAttemptAt > 15000) restartVideo(current);
    else if (hasFrame && now - lastFrameAt > 8000) restartVideo(current);
    else updateStats();
  }, 1000);
}

function closeRTC() {
  const previous=rtcViewer;rtcViewer=null;previous?.close();
  rtcSound?.disconnect();rtcSound=null;
  if($('rtc-feed'))$('rtc-feed').style.display='none';
  streamFeed.style.opacity='';
}

function connectRTC(current,pairingResult) {
  const base=bridgeUrl,session=remoteSession,video=$('rtc-feed');
  let ready=false,started=performance.now(),fallingBack=false;
  sourceGeometry=[pairingResult.nativeWidth,pairingResult.nativeHeight];sourceViewport=null;
  videoAttemptAt=started;mediaMode='rtc';videoTargetFps=30;
  const active=()=>current===epoch&&rtcViewer===viewer;
  async function fallback(reason='connection-timeout'){
    if(!active()||fallingBack)return;
    if(document.hidden){resumeRtcFailure=()=>fallback(reason);return;}
    fallingBack=true;
    connectionReport.rtc=viewer?.report?.(reason)||{reason};
    rtcFailures.set(base,connectionReport.rtc);
    rtcCooldowns.set(base,Date.now()+(ready&&hasFrame?300000:900000));
    clearInterval(heartbeat);clearInterval(watchdog);heartbeat=watchdog=null;
    pendingInput=[];pressedCodes.clear();heldMouseButtons.clear();controlReady=false;
    closeRTC();controlSocket=null;hasFrame=false;streamFeed.style.display='none';
    streamPlaceholder.style.display='flex';showMatrixLoading();
    // Confirm ownership was released before opening a second input transport.
    try{await bridgeFetch('/control/rtc/close',{session},base);}catch(_){
      if(current===epoch)return recoverControl('WebRTC handover failed.');
      return;
    }
    if(current===epoch)connectSockets(current,{...pairingResult,webRTC:false});
  }
  let viewer=null;
  try{viewer=rtcViewer=new window.NodeRTC({video,session,audio:true,
    trickle:pairingResult.trickleICE===true,
    iceServers:pairingResult.iceServers||[],
    signal:body=>bridgeFetch('/control/rtc/offer',body,base,20000),
    sendCandidates:body=>bridgeFetch('/control/rtc/candidates',body,base),
    onFailure:fallback,
    onInput(message,input){
      if(!active())return;
      if(message.type==='ready'){
        ready=controlReady=true;controlSocket=input;lastPongAt=performance.now();
        heartbeat=setInterval(()=>{if(active())pingControl(input);},2000);
        pingControl(input);
      }else if(message.type==='pong'){
        lastPongAt=performance.now();rttMs=Math.max(0,lastPongAt-message.t);
        if(hasFrame)controlRetries=0;
      }else if(message.type==='input-blocked'){
        clearHeldInput();controlNoticeUntil=performance.now()+4000;
        rdpConnStatus.textContent='Input blocked by Windows. Approve UAC locally.';
      }
    },
    onFrame(width,height){
      if(!active()||!width||!height)return;
      if(streamFeed.width!==width||streamFeed.height!==height){streamFeed.width=width;streamFeed.height=height;}
      videoTargetFps=viewer.info?.maxFps||30;
      painted++;lastFrameAt=performance.now();capturePaused=false;videoRetries=0;
      if(!hasFrame){
        hasFrame=true;video.style.display='block';streamFeed.style.display='block';streamFeed.style.opacity='0';
        streamPlaceholder.style.display='none';setOverlayState('live');streamFeed.focus({preventScroll:true});
      }
    },
    onAudio(stream){
      if(!active())return;primeAudio();
      if(audioContext&&audioGain){rtcSound?.disconnect();rtcSound=audioContext.createMediaStreamSource(stream);rtcSound.connect(audioGain);}
    },
    onStats(stats){if(active()){receivedBytes+=stats.bytes;videoBufferMs=stats.bufferMs;rtcRoute=stats.route;}}
  });}catch(error){connectionReport.rtc={reason:'browser-setup-failed',stage:'browser-setup'};fallback('browser-setup-failed');return;}
  watchdog=setInterval(()=>{
    if(!active()||document.hidden)return;
    const now=performance.now();
    if(now<resumeGraceUntil)return;
    if((!ready||!hasFrame)&&now-started>12000)return fallback('connection-timeout');
    if(ready&&now-lastPongAt>12000)return fallback('input-heartbeat-timeout');
    if(hasFrame&&now-lastFrameAt>6000)return fallback('video-stalled');
    updateStats();
  },1000);
  viewer.start();
}

function startPreferredVideo(current, pairingResult, paired = false) {
  h264Available = pairingResult?.h264Socket === true && typeof VideoDecoder !== 'undefined' && typeof EncodedVideoChunk !== 'undefined';
  sourceGeometry = [pairingResult.nativeWidth, pairingResult.nativeHeight];
  startVideo(current, paired);
}

function closeH264Decoder() {
  if(h264PaintRequest!==null)cancelAnimationFrame(h264PaintRequest);
  h264PaintRequest=null;
  if(h264PaintFrame)h264PaintFrame.close();
  h264PaintFrame=null;
  for(const frame of h264JitterFrames)frame.close();
  h264JitterFrames=[];h264NextPaintAt=0;
  if(h264Decoder && h264Decoder.state!=='closed')h264Decoder.close();
  h264Decoder=null;
}

function paintH264Frame(active) {
  h264PaintRequest=null;
  const framePeriod=1000/videoTargetFps;
  const paintTime=performance.now();
  if(videoTargetFps<60 && paintTime+1<h264NextPaintAt) {
    h264PaintRequest=requestAnimationFrame(()=>paintH264Frame(active));
    return;
  }
  const frame=videoTargetFps<60?h264JitterFrames.shift():h264PaintFrame;
  if(videoTargetFps>=60)h264PaintFrame=null;
  if(!frame)return;
  try {
    if(!active())return;
    if(streamFeed.width!==frame.displayWidth||streamFeed.height!==frame.displayHeight){streamFeed.width=frame.displayWidth;streamFeed.height=frame.displayHeight;}
    context.drawImage(frame,0,0,streamFeed.width,streamFeed.height);
    painted++;lastFrameAt=performance.now();capturePaused=false;videoRetries=0;
    if(!hasFrame){hasFrame=true;streamFeed.style.display='block';streamPlaceholder.style.display='none';setOverlayState('live');streamFeed.focus({preventScroll:true});}
  } finally {frame.close();}
  if(videoTargetFps<60){
    // Keep a fixed 30 Hz clock. Resetting from the actual paint time makes a
    // 60 Hz browser miss the next tick and visibly fall to about 20 FPS.
    h264NextPaintAt=paintTime-h264NextPaintAt>framePeriod*2
      ? paintTime+framePeriod : h264NextPaintAt+framePeriod;
    if(h264JitterFrames.length)h264PaintRequest=requestAnimationFrame(()=>paintH264Frame(active));
  }
}

function startH264Video(current) {
  closeH264Decoder();
  mediaMode='h264';sourceViewport=null;
  const socket=videoSocket=makeSocket('/control/h264');
  socket.binaryType='arraybuffer';videoAttemptAt=performance.now();
  let config=null,needKey=true,lastSequence=0;
  const submitted=new Map();
  const active=()=>current===epoch && videoSocket===socket;
  const ack=sequence=>{if(active()&&socket.readyState===WebSocket.OPEN)socket.send(JSON.stringify({type:'ack',sequence}));};
  const recover=()=>{if(active())restartVideo(current,socket);};
  socket.onopen=()=>{if(!active())return socket.close();socket.send(JSON.stringify({type:'auth',session:remoteSession}));};
  socket.onmessage=event=>{
    if(!active())return;
    try {
      if(typeof event.data==='string') {
        const message=JSON.parse(event.data);
        if(message.type==='error')return recover();
        if(message.type!=='ready')return;
        if(!/^avc1\.[0-9a-f]{6}$/i.test(message.codec)||!(message.width>0&&message.height>0))throw new Error('Invalid codec');
        videoTargetFps=[20,30,60].includes(message.fps)?message.fps:60;
        config={codec:message.codec,codedWidth:message.width,codedHeight:message.height,optimizeForLatency:true};
        sourceGeometry=[message.nativeWidth,message.nativeHeight];
        closeH264Decoder();
        h264Decoder=new VideoDecoder({
          output:frame=>{
              if(!active()){frame.close();return;}
              h264DecodeErrors=0;
              const sample=submitted.get(frame.timestamp);
              if(sample){submitted.delete(frame.timestamp);ack(sample.sequence);videoBufferMs=performance.now()-sample.at;}
              // Keep at most two decoded frames for the 30 Hz HTTPS route.
              // This masks short arrival bursts without a growing playback delay.
              if(videoTargetFps<60){
                const now=performance.now();
                if(!h264JitterFrames.length && h264NextPaintAt && now-h264NextPaintAt>1000/videoTargetFps*1.5)
                  h264NextPaintAt=0;
                h264JitterFrames.push(frame);
                while(h264JitterFrames.length>2)h264JitterFrames.shift().close();
                if(!h264NextPaintAt){
                  h264NextPaintAt=now+(now<h264JitterCushionUntil?1000/videoTargetFps:0);
                }
              }else{
                if(h264PaintFrame)h264PaintFrame.close();
                h264PaintFrame=frame;
              }
              if(h264PaintRequest===null)h264PaintRequest=requestAnimationFrame(()=>paintH264Frame(active));
          },
          error:()=>{if(++h264DecodeErrors>=3)h264Failed=true;recover();}
        });
        try { h264Decoder.configure(config); }
        catch (error) { h264Failed=true;throw error; }
        needKey=true;submitted.clear();
        return;
      }
      if(!config||!h264Decoder||event.data.byteLength<=5)throw new Error('Invalid H.264 frame');
      const header=new DataView(event.data),sequence=header.getUint32(0,true),key=header.getUint8(4)===1;
      receivedBytes+=event.data.byteLength;
      const oldest = submitted.values().next().value;
      // A short delivery burst is not a stalled decoder. Resetting merely at
      // seven queued chunks turns transient jitter into a wait for the next IDR.
      const decoderBehind = h264Decoder.decodeQueueSize > 18 ||
        (h264Decoder.decodeQueueSize > 6 && oldest && performance.now()-oldest.at > 120);
      if((lastSequence && sequence!==lastSequence+1)||decoderBehind) {
        h264Decoder.reset();h264Decoder.configure(config);submitted.clear();needKey=true;
        if(!key)socket.send(JSON.stringify({type:'resync'}));
      }
      lastSequence=sequence;
      if(needKey&&!key){ack(sequence);return;}
      needKey=false;
      const timestamp=Math.round(sequence*1000000/videoTargetFps);
      submitted.set(timestamp,{sequence,at:performance.now()});
      h264Decoder.decode(new EncodedVideoChunk({type:key?'key':'delta',timestamp,duration:Math.round(1000000/videoTargetFps),data:new Uint8Array(event.data,5)}));
    } catch (_) {if(!config||!h264Decoder)h264Failed=true;recover();}
  };
  socket.onerror=()=>{};
  socket.onclose=()=>{if(active()){videoSocket=null;closeH264Decoder();scheduleVideoReconnect(current);}};
}

function startVideo(current, paired = false) {
  clearTimeout(videoReconnectTimer);
  videoReconnectTimer = null;
  if (current !== epoch || (!controlReady && !paired)) return;
  if(h264Available&&!h264Failed)return startH264Video(current);
  closeH264Decoder();mediaMode='jpeg';
  videoAttemptAt = performance.now();
  const socket = videoSocket = makeSocket('/control/frames');
  socket.binaryType = 'arraybuffer';
  socket.onopen = () => {
    if (current !== epoch) return socket.close();
    socket.send(JSON.stringify({ type: 'auth', session: remoteSession }));
  };
  socket.onmessage = event => {
    if (current !== epoch || videoSocket !== socket) return;
    if (typeof event.data === 'string') {
      try {
        const message = JSON.parse(event.data);
        if (message.type === 'error') restartVideo(current, socket);
        else if (message.type === 'paused') {
          capturePaused=true; lastFrameAt=performance.now();
          clearHeldInput(); streamFeed.style.display='none'; streamPlaceholder.style.display='flex';
          streamPlaceholder.classList.remove('matrix-loading');
          connMessage.textContent=message.message || 'Windows desktop unavailable; waiting to resume…';
          rdpConnStatus.textContent='Capture paused';
        } else if (message.type === 'idle') { lastFrameAt = performance.now(); }
      } catch (_) { restartVideo(current, socket); }
      return;
    }
    const data = event.data;
    if (data.byteLength <= 28) return restartVideo(current, socket);
    const header = new DataView(data);
    const frame = {
      sequence: header.getUint32(0, true),
      width: header.getUint32(12, true), height: header.getUint32(16, true),
      nativeWidth: header.getUint32(20, true), nativeHeight: header.getUint32(24, true),
      jpeg: new Blob([new Uint8Array(data, 28)], { type: 'image/jpeg' }), socket, current
    };
    lastFrameAt = performance.now();
    videoRetries = 0;
    receivedBytes += data.byteLength;
    // Decode at most one frame and retain only the newest waiting frame.
    if (waitingFrame) ackFrame(waitingFrame);
    waitingFrame = frame;
    decodeLatest();
  };
  // onclose performs recovery; onerror is followed by onclose in browsers.
  socket.onerror = () => {};
  socket.onclose = () => {
    if (videoSocket !== socket) return;
    videoSocket = null;
    if (current === epoch && controlReady) scheduleVideoReconnect(current);
  };
}

function restartVideo(current, socket = videoSocket) {
  if (current !== epoch || !controlReady) return;
  if (socket && socket === videoSocket) {
    videoSocket = null;
    closeH264Decoder();
    try { socket.close(); } catch (_) {}
  }
  scheduleVideoReconnect(current);
}

function scheduleVideoReconnect(current) {
  if (current !== epoch || !controlReady || videoReconnectTimer) return;
  if (document.hidden) { videoOnResume = true; return; }
  const delay = Math.min(2000, 250 * (2 ** Math.min(videoRetries++, 3)));
  lastFrameAt = performance.now();
  rdpConnStatus.textContent = 'Recovering video…';
  setOverlayState('connecting');
  videoReconnectTimer = setTimeout(() => {
    videoReconnectTimer = null;
    if(document.hidden){videoOnResume=true;return;}
    startVideo(current);
  }, delay);
}

function ackFrame(frame) {
  if (frame.socket.readyState === WebSocket.OPEN) {
    frame.socket.send(JSON.stringify({ type: 'ack', sequence: frame.sequence }));
  }
}

async function decodeLatest() {
  if (decoding) return;
  decoding = true;
  try {
    while (waitingFrame) {
      const frame = waitingFrame;
      waitingFrame = null;
      let bitmap;
      try {
        bitmap = await createImageBitmap(frame.jpeg);
        if (frame.current !== epoch || frame.socket !== videoSocket) continue;
        if (bitmap.width !== frame.width || bitmap.height !== frame.height) throw new Error('Invalid frame dimensions');
        if (streamFeed.width !== bitmap.width || streamFeed.height !== bitmap.height) {
          streamFeed.width = bitmap.width;
          streamFeed.height = bitmap.height;
        }
        sourceViewport={left:0,top:0,width:bitmap.width,height:bitmap.height,frameWidth:bitmap.width,frameHeight:bitmap.height};
        // Draw immediately; no video playback buffer and no extra animation-frame delay.
        context.drawImage(bitmap, 0, 0);
          if (capturePaused) {
            streamFeed.style.display='block';streamPlaceholder.style.display='none';
            setOverlayState('live');
          }
          capturePaused=false;
          decodeFailures = 0;
          if (!sourceGeometry || sourceGeometry[0] !== frame.nativeWidth || sourceGeometry[1] !== frame.nativeHeight) {
            sourceGeometry = [frame.nativeWidth, frame.nativeHeight];
          }
        painted++;
        if (!hasFrame) {
          hasFrame = true;
          streamFeed.style.display = 'block';
          streamPlaceholder.style.display = 'none';
          setOverlayState('live');
          rdpConnStatus.textContent = 'Live';
          streamFeed.focus({ preventScroll: true });
        }
      } catch (_) {
        decodeFailures++;
        // A damaged frame should not take down the entire remote session.
        if (frame.current === epoch && decodeFailures >= 3 && frame.socket === videoSocket) {
          restartVideo(frame.current, frame.socket);
        }
      } finally {
        bitmap?.close();
        ackFrame(frame);
      }
    }
  } finally { decoding = false; }
}

function updateStats() {
  if (!hasFrame || capturePaused || performance.now()<controlNoticeUntil) return;
  const now = performance.now(), seconds = (now - statsAt) / 1000;
  if (seconds < 1) return;
  const targetFps = mediaMode==='h264'||mediaMode==='rtc' ? videoTargetFps : 60;
  const fps = Math.min(targetFps, Math.round(painted / seconds));
  const mbps = (receivedBytes * 8 / seconds / 1000000).toFixed(1);
  const resolution = streamFeed.width+'×'+streamFeed.height;
  rdpConnStatus.textContent = (mediaMode==='rtc'?rtcRoute+' · ':mediaMode==='h264'?'HD · ':'Standard · ') + resolution + ' · ' + fps +
    '/'+targetFps+' FPS · ' + (rttMs === null ? '…' : Math.round(rttMs)) + ' ms input RTT' +
    ' · '+mbps+' Mbps'+(videoBufferMs!==null&&['h264','rtc'].includes(mediaMode)?' · '+Math.round(videoBufferMs)+(mediaMode==='rtc'?' ms buffer':' ms decode'):'');
  painted = receivedBytes = 0;
  statsAt = now;
}

// The same object-fit:contain geometry is used for drawing and hit testing.
// CSS pixels already include browser zoom: multiplying by devicePixelRatio
// here would introduce a second scaling error.
function imagePoint(event, clamp = false) {
  if (!hasFrame || capturePaused || !sourceGeometry) return null;
  const rect = streamFeed.getBoundingClientRect();
  const scale = Math.min(rect.width / streamFeed.width, rect.height / streamFeed.height);
  if (!(scale > 0)) return null;
  const width = streamFeed.width * scale, height = streamFeed.height * scale;
  const encodedX = (event.clientX - rect.left - (rect.width - width) / 2) / scale;
  const encodedY = (event.clientY - rect.top - (rect.height - height) / 2) / scale;
  const view=sourceViewport||{left:0,top:0,width:streamFeed.width,height:streamFeed.height};
  const x=encodedX-view.left,y=encodedY-view.top;
  if (!clamp && (x < 0 || x > view.width || y < 0 || y > view.height)) return null;
  return { x: Math.max(0, Math.min(1, x / view.width)), y: Math.max(0, Math.min(1, y / view.height)), geometry: sourceGeometry.slice() };
}

function sendControl(message) {
  if (!controlReady || controlSocket?.readyState !== WebSocket.OPEN) return;
  // Coalesce only unsent moves; never reorder movement across a click/key.
  if (message.samples && pendingInput.at(-1)?.samples && pendingInput.at(-1).samples.length + message.samples.length <= 32) {
    pendingInput.at(-1).samples.push(...message.samples);
  } else if (message.kind === 'pointer' && message.action === 'move' && pendingInput.at(-1)?.action === 'move') {
    pendingInput[pendingInput.length - 1] = message;
  } else { pendingInput.push(message); }
  if (pendingInput.length > 64) compactPendingInput();
  // At high mouse polling rates, one message per sample can overwhelm the
  // browser and Python. Batch for at most 4 ms, retaining each displacement.
  if(message.samples && pendingInput.at(-1)?.samples?.length<32) {
    if(!moveTimer)moveTimer=setTimeout(flushInput,4);
  } else flushInput();
}

function compactPendingInput() {
  // Only do this after a network stall. Keep clicks and keys in order while
  // preserving the total relative displacement of queued mouse movement.
  const compact = [];
  const displacement = message => message.samples
    ? message.samples.reduce((sum, sample) => [sum[0] + sample[0], sum[1] + sample[1]], [0, 0])
    : [message.deltaX || 0, message.deltaY || 0];
  for (const message of pendingInput) {
    const previous = compact.at(-1);
    if (message.kind === 'pointer' && message.action === 'move-relative') {
      const [deltaX, deltaY] = displacement(message);
      if (previous?.kind === 'pointer' && previous.action === 'move-relative') {
        previous.deltaX += deltaX;
        previous.deltaY += deltaY;
      } else compact.push({kind:'pointer', action:'move-relative', deltaX, deltaY});
    } else if (message.kind === 'pointer' && message.action === 'move' && previous?.kind === 'pointer' && previous.action === 'move') {
      compact[compact.length - 1] = message;
    } else compact.push(message);
  }
  pendingInput = compact;
}

function flushInput() {
  clearTimeout(moveTimer);
  moveTimer = null;
  if (!controlReady || controlSocket?.readyState !== WebSocket.OPEN) return;
  if (pendingInput.length > 64) compactPendingInput();
  if (pendingInput.length > 256 || controlSocket.bufferedAmount > 65536) {
    return recoverControl('Input connection is congested. Reconnecting...');
  }
  while (pendingInput.length && controlSocket.bufferedAmount < 4096) {
    controlSocket.send(JSON.stringify(pendingInput.shift()));
  }
  if (pendingInput.length) moveTimer = setTimeout(flushInput, 4);
}

function flushPointer() {
  if (pendingMove) {
    const message = pendingMove;
    pendingMove = null;
    lastSentMove = performance.now();
    sendControl(message);
  }
}

function queueRelativeMovement(deltaX, deltaY) {
  if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY) || (!deltaX && !deltaY)) return;
  // Preserve individual raw samples. Windows pointer acceleration is velocity
  // sensitive, so combining eight milliseconds changes fast-movement physics.
  sendControl({kind:'pointer', action:'move-relative', deltaX:deltaX*mouseSpeed*3, deltaY:deltaY*mouseSpeed*3});
}

function forwardLockedMovement(event) {
  if (!mouseLocked() || !controlReady || capturePaused) return;
  const coalesced = typeof event.getCoalescedEvents === 'function' ? event.getCoalescedEvents() : [];
  const samples=coalesced.length ? coalesced : [event];
  if(inputSamples) {
    const deltas=samples.filter(s=>Number.isFinite(s.movementX)&&Number.isFinite(s.movementY)&&(s.movementX||s.movementY))
      .map(s=>[s.movementX*mouseSpeed*3,s.movementY*mouseSpeed*3]);
    for(let i=0;i<deltas.length;i+=32)sendControl({kind:'pointer',action:'move-relative',samples:deltas.slice(i,i+32)});
    return;
  }
  for (const sample of samples) {
    queueRelativeMovement(sample.movementX, sample.movementY);
  }
}

function movePointer(event) {
  if (mouseLocked()) return;
  const point = imagePoint(event, activePointer !== null);
  if (!point) return;
  lastPoint = point;
  pendingMove = { kind: 'pointer', action: 'move', ...point };
  if (performance.now() - lastSentMove >= 8) flushPointer();
  else if (!pointerTimer) pointerTimer = setTimeout(() => { pointerTimer = null; flushPointer(); }, 8);
}
let pointerTimer = null;
function mouseLocked() { return document.pointerLockElement === streamFeed; }
async function lockGameMouse() {
  if (!controlReady || !hasFrame) return;
  if (mouseLocked()) return;
  flushPointer();
  streamFeed.focus({preventScroll:true});
  try {
    try { await streamFeed.requestPointerLock({unadjustedMovement:true}); }
    catch (error) {
      if (!['NotSupportedError','TypeError'].includes(error?.name)) throw error;
      await streamFeed.requestPointerLock();
    }
  } catch (_) { rdpConnStatus.textContent = 'Mouse lock was blocked by your browser. Click the stream, then press the backtick key again.'; }
}
function handlePointerLockChange() {
  const locked = mouseLocked();
  if (locked) {
    // Preserve the button that caused pointer lock so click-drag still works.
    pendingMove = null;
    streamFeed.focus({preventScroll:true});
  } else {
    clearHeldInput();
  }
  document.body.classList.toggle('mouse-locked', locked);
}
document.addEventListener('pointerlockchange', handlePointerLockChange);
document.addEventListener('pointerlockerror', () => {
  rdpConnStatus.textContent = 'Mouse lock was blocked by your browser. Click the stream, then press the backtick key again.';
});
const rawPointerUpdates = 'onpointerrawupdate' in window;
if (rawPointerUpdates) document.addEventListener('pointerrawupdate', forwardLockedMovement, {passive:true});
document.addEventListener('mousemove', event => {
  if (!rawPointerUpdates) forwardLockedMovement(event);
});
streamFeed.addEventListener('pointermove', movePointer);
streamFeed.addEventListener('pointerenter', movePointer);
function mouseButtonDown(event) {
  const point = mouseLocked() ? {} : imagePoint(event);
  if (!point || !controlReady || ![0, 1, 2].includes(event.button)) return;
  event.preventDefault();
  if (heldMouseButtons.has(event.button)) return;
  heldMouseButtons.add(event.button);
  flushPointer();
  streamFeed.focus({ preventScroll: true });
  activePointer = event.pointerId ?? 'mouse';
  lastPoint = point;
  sendControl({ kind: 'pointer', action: 'down', button: event.button, ...point });
}
function mouseButtonUp(event) {
  if (!heldMouseButtons.delete(event.button)) return;
  event.preventDefault();
  flushPointer();
  const point = mouseLocked() ? {} : imagePoint(event, true) || lastPoint;
  sendControl({ kind: 'pointer', action: 'up', button: event.button, ...point });
  if (!heldMouseButtons.size) activePointer = null;
}
// Pointer events report only the first press/last release of a mouse chord.
// Mouse events preserve every edge (RMB aim + LMB fire), including release outside.
streamFeed.addEventListener('mousedown', mouseButtonDown);
document.addEventListener('mouseup', mouseButtonUp);
streamFeed.addEventListener('pointerdown', event => {if(event.pointerType!=='mouse')mouseButtonDown(event);});
document.addEventListener('pointerup', event => {if(event.pointerType!=='mouse')mouseButtonUp(event);});
streamFeed.addEventListener('pointercancel', clearHeldInput);
streamFeed.addEventListener('lostpointercapture', () => { if (activePointer !== null && !mouseLocked()) clearHeldInput(); });
streamFeed.addEventListener('contextmenu', event => event.preventDefault());
streamFeed.addEventListener('dragstart', event => event.preventDefault());
streamFeed.addEventListener('wheel', event => {
  const point = mouseLocked() ? {} : imagePoint(event);
  if (!point || !controlReady) return;
  event.preventDefault();
  flushPointer();
  const factor = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? streamFeed.clientHeight : 1;
  sendControl({ kind: 'pointer', action: 'wheel', deltaX: event.deltaX * factor, deltaY: event.deltaY * factor, ...point });
}, { passive: false });

document.addEventListener('keydown', event => {
  if (!controlReady || !hasFrame || capturePaused) return;
  const mouseLockShortcut = event.key === "`" || event.code === "Backquote";
  const editable=event.target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(event.target?.tagName || '');
  if (mouseLockShortcut && rdpOverlay.classList.contains('active') && !editable && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey) {
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) {
      if (mouseLocked()) document.exitPointerLock();
      else lockGameMouse();
    }
    return;
  }
  if (document.activeElement !== streamFeed) return;
  if ((mouseLocked() && event.code === 'Escape') || (event.code === 'Escape' && event.ctrlKey && event.altKey)) {
    if (mouseLocked()) document.exitPointerLock();
    event.preventDefault(); clearHeldInput(); streamFeed.blur(); return;
  }
  event.preventDefault();
  event.stopPropagation();
  if (mouseLocked() && event.repeat && pressedCodes.has(event.code)) return;
  pressedCodes.add(event.code);
  flushPointer();
  sendControl({ kind: 'key', action: 'down', code: event.code });
});
document.addEventListener('keyup', event => {
  if (!pressedCodes.has(event.code)) return;
  event.preventDefault();
  pressedCodes.delete(event.code);
  sendControl({ kind: 'key', action: 'up', code: event.code });
});
window.addEventListener('blur', clearHeldInput);
streamFeed.addEventListener('blur', clearHeldInput);
document.addEventListener('visibilitychange', () => { if (document.hidden) clearHeldInput(); });
window.addEventListener('pagehide', closeOverlay);

function clearHeldInput() {
  pendingMove = null;
  activePointer = null;
  pressedCodes.clear();
  heldMouseButtons.clear();
  pendingInput = [];
  sendControl({ kind: 'clear' });
}

function stopConnections() {
  stopAudio();
  if (mouseLocked()) document.exitPointerLock();
  epoch++;
  reconnectOnResume = videoOnResume = false;
  resumeGraceUntil = 0;
  resumeRtcFailure = null;
  closeRTC();
  if($('connection-report-panel'))$('connection-report-panel').hidden=true;
  controlReady = hasFrame = false;
  clearInterval(heartbeat); clearInterval(watchdog);
  clearTimeout(moveTimer); clearTimeout(pointerTimer); clearTimeout(videoReconnectTimer);
  clearTimeout(reconnectControlTimer);reconnectControlTimer=null;capturePaused=false;
  heartbeat = watchdog = moveTimer = pointerTimer = videoReconnectTimer = null;
  pendingInput = [];
  pendingMove = waitingFrame = null;
  sourceGeometry = lastPoint = activePointer = null;
  sourceViewport=null;
  pressedCodes.clear();
  heldMouseButtons.clear();
  controlSocket?.close(); videoSocket?.close();
  closeH264Decoder();h264Available=false;h264Failed=false;h264DecodeErrors=0;videoTargetFps=60;
  h264JitterCushionUntil=0;
  mediaMode=null;videoBufferMs=null;
  controlSocket = videoSocket = null;
  if (remoteSession) bridgeFetch('/control/release', { session: remoteSession }).catch(() => {});
  remoteSession = null;
  painted = receivedBytes = 0;
  rttMs = null;
  videoRetries = decodeFailures = 0;
  videoAttemptAt = 0;
  streamFeed.style.display = 'none';
  streamPlaceholder.style.display = 'flex';
}

function showMatrixLoading() {
  connMessage.textContent = 'Decoding';
  connMessage.title = '';
  streamPlaceholder.classList.add('matrix-loading');
}

function failDesktop(message) {
  stopConnections();
  setOverlayState('error');
  rdpConnStatus.textContent = 'Disconnected';
  streamPlaceholder.classList.remove('matrix-loading');
  connMessage.textContent = /pairing code|password|Account/.test(message)
    ? 'Check your sign-in details and this computer’s connection settings.'
    : 'Couldn’t connect. Check that your computer is online, then try again.';
  connMessage.title = message;
}

function recoverControl(reason = 'The control connection was interrupted.') {
  if(reconnectControlTimer||reconnectOnResume)return;
  controlRetries=Math.min(controlRetries+1,10);
  const monitor=activeMonitor, delay=Math.min(30000,750*2**Math.min(controlRetries,6));
  stopConnections();
  showMatrixLoading();
  connMessage.title=reason;
  rdpConnStatus.textContent='Reconnecting…';
  if(document.hidden){reconnectOnResume=true;return;}
  reconnectControlTimer=setTimeout(()=>{
    reconnectControlTimer=null;
    if(document.hidden){reconnectOnResume=true;return;}
    openDesktop(monitor);
  },delay);
}

function retryPendingConnection() {
  if (document.hidden || !rdpOverlay.classList.contains('active')) return;
  if (reconnectControlTimer || reconnectOnResume) {
    clearTimeout(reconnectControlTimer);
    reconnectControlTimer=null;
    reconnectOnResume=false;
    openDesktop(activeMonitor);
    return;
  }
  if(resumeRtcFailure){const resume=resumeRtcFailure;resumeRtcFailure=null;resume();return;}
  if(!controlReady)return;
  if(!pingControl()){
    recoverControl('The control transport closed while the browser was in the background.');
    return;
  }
  // Background timers and video presentation can pause even when the link is healthy.
  // Give the live transports a chance to answer before treating old timestamps as a failure.
  resumeGraceUntil=performance.now()+4000;
  if(!rtcViewer && (videoOnResume || videoReconnectTimer || !videoSocket)){
    videoOnResume=false;
    startVideo(epoch);
  }
}
window.addEventListener('online', retryPendingConnection);
window.addEventListener('pageshow', retryPendingConnection);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) retryPendingConnection();
});

function closeOverlay() {
  stopConnections();
  rdpOverlay.classList.remove('active');
  document.body.classList.remove('viewing-desktop');
}

function setOverlayState(state) {
  rdpStatusDot.style.background = state === 'live' ? '#fff' : '#888';
}

$('rdp-close-btn').addEventListener('click', closeOverlay);
function syncBrowserFullscreen() {
  const fillsScreen = document.fullscreenElement ||
    (Math.abs(window.innerWidth - screen.width) < 3 && Math.abs(window.innerHeight - screen.height) < 3);
  document.body.classList.toggle('browser-fullscreen', Boolean(fillsScreen));
}
document.addEventListener('fullscreenchange', syncBrowserFullscreen);
window.addEventListener('resize', syncBrowserFullscreen);
syncBrowserFullscreen();

function transitionTo(targetPage) {
  document.querySelectorAll('.page').forEach(page => page.classList.remove('active', 'fade-out', 'fade-in'));
  targetPage.classList.add('active');
}
function showError(message) { errorMsg.textContent = message; errorMsg.classList.add('visible'); }
function hideError() { errorMsg.textContent = ''; errorMsg.classList.remove('visible'); }
