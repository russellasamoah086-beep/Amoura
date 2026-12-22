'use strict';

// Voice and video calls with WebRTC. The two browsers talk directly; our server
// only carries the "offer / answer / candidate" notes that set the link up.

const Calls = (() => {
  // Used only if the server cannot give us its list. Normally the server hands
  // out free STUN servers plus, if you set one up, a TURN relay (see README).
  const BACKUP_SERVERS = [{ urls: 'stun:stun.cloudflare.com:3478' }, { urls: 'stun:stun.l.google.com:19302' }];

  let call = null;    // the one call this tab is in
  let helpers = null; // { api, clientId, toast, nameOf }
  let queue = Promise.resolve(); // keeps incoming call events in order

  const layer = () => document.getElementById('call-layer');

  function send(action, extra = {}) {
    return helpers.api('/api/call', { method: 'POST', body: { action, client: helpers.clientId, ...extra } });
  }

  function button(label, onClick, className = '') {
    const b = document.createElement('button');
    b.textContent = label;
    b.className = className;
    b.addEventListener('click', onClick);
    return b;
  }

  function render(title, status, buttons, withVideo) {
    const box = document.createElement('div');
    box.className = 'call';
    const heading = document.createElement('h2');
    heading.textContent = title;
    const note = document.createElement('p');
    note.className = 'muted status';
    note.textContent = status;
    const row = document.createElement('div');
    row.className = 'row';
    row.append(...buttons);
    box.append(heading, note);

    const stage = document.createElement('div');
    stage.className = withVideo ? 'stage' : 'stage audio-only';
    if (!withVideo) {
      const orb = document.createElement('div'); orb.className = 'call-orb'; orb.setAttribute('aria-hidden','true');
      const mark = document.createElement('span'); mark.textContent = (title.trim()[0] || 'A').toUpperCase(); orb.append(mark); stage.append(orb);
    }
    if (call.local) {
      if (withVideo) {
      for (const [name, stream] of [['remote', call.remote], ['local', call.local]]) {
        const video = document.createElement('video');
        video.className = name;
        video.autoplay = true;
        video.playsInline = true;
        video.muted = name === 'local'; // never play your own mic back
        video.srcObject = stream;
        stage.append(video);
      }
      box.append(stage);
      }
    } else if (!withVideo) { box.append(stage); }
    box.append(row);
    layer().replaceChildren(box);
    layer().hidden = false;
  }

  function setStatus(text) {
    const note = layer().querySelector('.status');
    if (note) note.textContent = text;
  }

  function cleanUp() {
    if (!call) return;
    call.local?.getTracks().forEach((t) => t.stop()); // turns the camera light off
    call.pc?.close();
    call = null;
    layer().replaceChildren();
    layer().hidden = true;
  }

  function hangUp() {
    const id = call?.id;
    cleanUp();
    if (id) send('end', { callId: id }).catch(() => {});
  }

  async function getMedia(kind) {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Calls need HTTPS (or localhost) for the camera and microphone.');
    }
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: true, video: kind === 'video' });
    } catch {
      throw new Error('Please allow the microphone/camera, and check nothing else is using it.');
    }
  }

  function inCallControls() {
    const toggle = (label, offLabel, tracks) => {
      const b = button(label, () => {
        const list = tracks();
        list.forEach((t) => { t.enabled = !t.enabled; });
        b.textContent = list[0]?.enabled ? label : offLabel;
      });
      return b;
    };
    const controls = [toggle('Mute', 'Unmute', () => call.local.getAudioTracks())];
    if (call.kind === 'video') controls.push(toggle('Camera off', 'Camera on', () => call.local.getVideoTracks()));
    controls.push(button('Hang up', hangUp, 'danger'));
    return controls;
  }

  async function loadIceServers() {
    try {
      const { iceServers } = await helpers.api('/api/ice');
      if (Array.isArray(iceServers) && iceServers.length) return iceServers;
    } catch { /* use the backup list */ }
    return BACKUP_SERVERS;
  }

  // Returns false if the call was ended while we were getting ready.
  async function createPeer() {
    const current = call;
    const iceServers = await loadIceServers();
    if (call !== current) return false;
    const pc = new RTCPeerConnection({ iceServers });
    current.local.getTracks().forEach((track) => pc.addTrack(track, current.local));
    pc.ontrack = (event) => {
      current.remote.addTrack(event.track);
      // Re-attach the stream so the browser notices the new track and plays it.
      const screen = layer().querySelector('video.remote');
      if (!screen) return;
      screen.srcObject = null;
      screen.srcObject = current.remote;
      screen.play().catch(() => {});
    };

    // Send setup notes one after another so they arrive in the right order.
    let outbox = Promise.resolve();
    current.signal = (data) => {
      outbox = outbox.then(() => send('signal', { callId: current.id, data })).catch(() => {});
    };
    pc.onicecandidate = (event) => { if (event.candidate) current.signal({ candidate: event.candidate }); };
    pc.onconnectionstatechange = () => {
      if (call !== current) return;
      if (pc.connectionState === 'connected') setStatus('Connected');
      if (pc.connectionState === 'disconnected') setStatus('Reconnecting…');
      if (pc.connectionState === 'failed') {
        helpers.toast('Could not connect the call. These networks may need the relay (TURN) server switched on.');
        hangUp();
      }
    };
    current.pc = pc;
    return true;
  }

  async function start(username, kind) {
    if (call) return helpers.toast('Finish your current call first.');
    const mine = { kind, peer: username, remote: new MediaStream(), candidates: [], id: null };
    call = mine;
    try {
      const local = await getMedia(kind);
      if (call !== mine) return local.getTracks().forEach((t) => t.stop());
      mine.local = local;
      const { callId } = await send('start', { to: username, kind });
      if (call !== mine) return send('end', { callId }); // cancelled while dialling
      mine.id = callId;
      render(helpers.nameOf(username), 'Ringing…', inCallControls(), kind === 'video');
    } catch (error) {
      helpers.toast(error.message);
      if (call === mine) cleanUp();
    }
  }

  function showIncoming({ callId, from, kind }) {
    if (call) return; // the server already refuses calls to busy people
    call = { id: callId, kind, peer: from, remote: new MediaStream(), candidates: [] };

    const answer = async (event) => {
      event.target.disabled = true;
      const mine = call;
      try {
        const local = await getMedia(kind);
        if (call !== mine) return local.getTracks().forEach((t) => t.stop());
        mine.local = local;
        if (!(await createPeer())) return;
        render(helpers.nameOf(from), 'Connecting…', inCallControls(), kind === 'video');
        await send('accept', { callId });
      } catch (error) {
        helpers.toast(error.message);
        if (call === mine) hangUp();
      }
    };

    render(
      helpers.nameOf(from),
      kind === 'video' ? 'Incoming video call' : 'Incoming voice call',
      [button('Answer', answer, 'primary'), button('Decline', hangUp, 'danger')],
      false,
    );
  }

  async function addQueuedCandidates() {
    for (const candidate of call.candidates.splice(0)) {
      await call.pc.addIceCandidate(candidate).catch(() => {});
    }
  }

  async function handle(event) {
    if (event.type === 'incoming') return showIncoming(event);

    // "accepted" can beat the reply to our own "start" request by a hair.
    if (call && call.id === null && event.type === 'accepted') call.id = event.callId;
    if (!call || event.callId !== call.id) return;

    if (event.type === 'ended') {
      cleanUp();
      return helpers.toast(event.reason);
    }

    if (event.type === 'accepted') {
      if (!(await createPeer())) return;
      render(helpers.nameOf(call.peer), 'Connecting…', inCallControls(), call.kind === 'video');
      await call.pc.setLocalDescription(await call.pc.createOffer());
      call.signal({ description: call.pc.localDescription });
      return;
    }

    const { description, candidate } = event.data || {};
    if (!call.pc) return;
    if (description) {
      await call.pc.setRemoteDescription(description);
      await addQueuedCandidates();
      if (description.type === 'offer') {
        await call.pc.setLocalDescription(await call.pc.createAnswer());
        call.signal({ description: call.pc.localDescription });
      }
    } else if (candidate) {
      if (call.pc.remoteDescription) await call.pc.addIceCandidate(candidate).catch(() => {});
      else call.candidates.push(candidate);
    }
  }

  return {
    init(options) { helpers = options; },
    start,
    hangUp,
    onEvent(event) {
      queue = queue.then(() => handle(event)).catch((error) => {
        console.error(error);
        helpers.toast('The call ran into a problem.');
        hangUp();
      });
    },
  };
})();
