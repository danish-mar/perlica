(() => {
  const joinBtn = document.getElementById("voiceJoinBtn");
  const muteBtn = document.getElementById("voiceMuteBtn");
  const deafenBtn = document.getElementById("voiceDeafenBtn");
  const spatialBtn = document.getElementById("voiceSpatialBtn");
  const resetPosBtn = document.getElementById("voiceResetPosBtn");
  const muteLabel = document.getElementById("voiceMuteLabel");
  const deafenLabel = document.getElementById("voiceDeafenLabel");
  const spatialLabel = document.getElementById("voiceSpatialLabel");
  const statusText = document.getElementById("voiceStatusText");
  const liveDot = document.getElementById("voiceLiveDot");
  const noticeEl = document.getElementById("voiceNotice");
  const stageEl = document.getElementById("voiceStage");
  const stageEmpty = document.getElementById("voiceStageEmpty");
  const peerListEl = document.getElementById("voicePeerList");
  const peerCountEl = document.getElementById("voicePeerCount");
  const latencyEl = document.getElementById("voiceLatency");

  const inputSelect = document.getElementById("voiceInputSelect");
  const outputSelect = document.getElementById("voiceOutputSelect");
  const outputWrap = document.getElementById("voiceOutputWrap");
  const qualitySelect = document.getElementById("voiceQualitySelect");
  const refreshDevsBtn = document.getElementById("voiceRefreshDevsBtn");

  const miniBar = document.getElementById("voiceMiniBar");
  const miniText = document.getElementById("voiceMiniText");
  const miniMuteBtn = document.getElementById("voiceMiniMuteBtn");
  const miniDeafenBtn = document.getElementById("voiceMiniDeafenBtn");
  const miniLeaveBtn = document.getElementById("voiceMiniLeaveBtn");

  if (!joinBtn || !stageEl || !peerListEl) return;

  // Wire format from client: [codecFlag, ...payload]
  // Server prepends [slot]:  [slot, codecFlag, ...payload]
  const CODEC_ULAW_8K = 0x01;   // 64 kbps  — best for weak/mobile internet
  const CODEC_ULAW_16K = 0x02;  // 128 kbps — default crisp speech, half PCM size
  const CODEC_PCM_16K = 0x03;   // 256 kbps — lossless LAN

  const QUALITY_MODES = {
    low: { flag: CODEC_ULAW_8K, rate: 8000, chunk: 256, label: "8kHz μ-law" },
    balanced: { flag: CODEC_ULAW_16K, rate: 16000, chunk: 512, label: "16kHz μ-law" },
    lan: { flag: CODEC_PCM_16K, rate: 16000, chunk: 512, label: "16kHz PCM" },
  };

  const VAD_THRESHOLD = 0.018;
  const VAD_HOLD_MS = 240;
  const MAX_BUFFERED_BYTES = 6144; // Drop stale mic frames on slow uploads

  let ws = null;
  let audioCtx = null;
  let mediaStream = null;
  let captureNode = null;
  let captureSource = null;
  let workletUrl = null;
  let pingTimer = null;
  let reconnectTimer = null;
  let wantConnected = false;
  let lastRttMs = null;

  let connected = false;
  let activeView = window.location.pathname.startsWith("/voice");
  let myClientId = null;
  let mySlot = 0;
  let muted = false;
  let deafened = false;
  let prevMutedBeforeDeafen = false;
  let spatialEnabled = true;
  let speaking = false;
  let lastSpeechAt = 0;
  let listenOnly = false;
  let selectedInputId = localStorage.getItem("perlica-voice-input") || "";
  let selectedOutputId = localStorage.getItem("perlica-voice-output") || "";
  let qualityKey = localStorage.getItem("perlica-voice-quality") || "balanced";
  if (!QUALITY_MODES[qualityKey]) qualityKey = "balanced";

  let peers = new Map();
  let slotToClient = new Map();
  let peerAudio = new Map();
  let peerVolumes = new Map();
  let localPositions = new Map();
  let dragState = null;

  // --- G.711 μ-law encode/decode (zero-latency 1:2 compression) ---
  const ULAW_BIAS = 0x84;
  const ULAW_CLIP = 32635;
  const ULAW_DECODE_TABLE = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    let mu = ~i & 0xff;
    let sign = mu & 0x80;
    let exp = (mu >> 4) & 0x07;
    let man = mu & 0x0f;
    let sample = ((man << 3) + ULAW_BIAS) << exp;
    sample -= ULAW_BIAS;
    if (sign) sample = -sample;
    ULAW_DECODE_TABLE[i] = sample / 32768;
  }

  function encodeULawSample(floatVal) {
    let s = Math.max(-1, Math.min(1, floatVal));
    let pcm = Math.round(s * 32767);
    let sign = 0;
    if (pcm < 0) {
      sign = 0x80;
      pcm = -pcm;
    }
    if (pcm > ULAW_CLIP) pcm = ULAW_CLIP;
    pcm += ULAW_BIAS;
    let exp = 7;
    for (let mask = 0x4000; (pcm & mask) === 0 && exp > 0; exp--, mask >>= 1) {}
    const man = (pcm >> (exp + 3)) & 0x0f;
    return ~(sign | (exp << 4) | man) & 0xff;
  }

  function esc(str) {
    return String(str ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function initials(name) {
    const parts = String(name || "?").trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return "?";
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function showNotice(msg) {
    if (!noticeEl) return;
    if (!msg) {
      noticeEl.hidden = true;
      noticeEl.textContent = "";
      return;
    }
    noticeEl.textContent = msg;
    noticeEl.hidden = false;
  }

  function updateLatencyLabel() {
    if (!latencyEl) return;
    const q = QUALITY_MODES[qualityKey];
    latencyEl.textContent = lastRttMs !== null ? `${lastRttMs}ms · ${q.label}` : `${q.label} · WS`;
  }

  async function refreshDevices() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const inputs = devices.filter((d) => d.kind === "audioinput");
      const outputs = devices.filter((d) => d.kind === "audiooutput");

      if (inputSelect) {
        const cur = selectedInputId;
        inputSelect.innerHTML =
          `<option value="">Default Microphone</option>` +
          inputs
            .map((d, idx) => {
              const label = d.label || `Microphone ${idx + 1}`;
              return `<option value="${esc(d.deviceId)}">${esc(label)}</option>`;
            })
            .join("");
        if (cur && inputs.some((d) => d.deviceId === cur)) {
          inputSelect.value = cur;
        }
      }

      const canSetSink = typeof AudioContext !== "undefined" && typeof AudioContext.prototype.setSinkId === "function";
      if (outputWrap && outputSelect && canSetSink && outputs.length) {
        outputWrap.hidden = false;
        const cur = selectedOutputId;
        outputSelect.innerHTML =
          `<option value="">Default Speaker</option>` +
          outputs
            .map((d, idx) => {
              const label = d.label || `Speaker ${idx + 1}`;
              return `<option value="${esc(d.deviceId)}">${esc(label)}</option>`;
            })
            .join("");
        if (cur && outputs.some((d) => d.deviceId === cur)) {
          outputSelect.value = cur;
        }
      }
    } catch {}
  }

  async function applyOutputDevice() {
    if (!audioCtx || typeof audioCtx.setSinkId !== "function") return;
    try {
      await audioCtx.setSinkId(selectedOutputId || "");
    } catch {}
  }

  function sendState(extra = {}) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const me = peers.get(myClientId);
    const payload = {
      type: "state",
      muted,
      deafened,
      speaking: muted || deafened ? false : speaking,
      ...extra,
    };
    if (me && payload.x === undefined && payload.y === undefined) {
      payload.x = me.x;
      payload.y = me.y;
    }
    try {
      ws.send(JSON.stringify(payload));
    } catch {}
  }

  function ensureAudioContext() {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      audioCtx = new AC({ latencyHint: "interactive" });
      applyOutputDevice();
    }
    if (audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function getPeerPos(peer) {
    return localPositions.get(peer.client_id) || { x: peer.x || 0, y: peer.y || 0 };
  }

  function updatePannerPosition(clientId) {
    const node = peerAudio.get(clientId);
    const peer = peers.get(clientId);
    if (!node || !peer || !audioCtx) return;

    const myPos = myClientId && peers.has(myClientId) ? getPeerPos(peers.get(myClientId)) : { x: 0, y: 0 };
    const theirPos = getPeerPos(peer);
    const now = audioCtx.currentTime;

    if (spatialEnabled && clientId !== myClientId) {
      const rx = (theirPos.x - myPos.x) * 4.5;
      const rz = (theirPos.y - myPos.y) * 4.5;
      node.panner.positionX.setTargetAtTime(rx, now, 0.025);
      node.panner.positionY.setTargetAtTime(0, now, 0.025);
      node.panner.positionZ.setTargetAtTime(rz, now, 0.025);
    } else {
      node.panner.positionX.setTargetAtTime(0, now, 0.025);
      node.panner.positionY.setTargetAtTime(0, now, 0.025);
      node.panner.positionZ.setTargetAtTime(0, now, 0.025);
    }

    const baseVol = peerVolumes.has(clientId) ? peerVolumes.get(clientId) : 1.0;
    node.gain.gain.setTargetAtTime(deafened ? 0 : baseVol, now, 0.02);
  }

  function updateAllPanners() {
    for (const cid of peerAudio.keys()) {
      updatePannerPosition(cid);
    }
  }

  function ensurePeerAudio(clientId) {
    if (peerAudio.has(clientId)) return peerAudio.get(clientId);
    const ctx = ensureAudioContext();
    const gain = ctx.createGain();
    const panner = ctx.createPanner();
    panner.panningModel = "HRTF";
    panner.distanceModel = "inverse";
    panner.refDistance = 1.2;
    panner.maxDistance = 12;
    panner.rolloffFactor = 1.2;
    gain.connect(panner);
    panner.connect(ctx.destination);
    const entry = { gain, panner, nextTime: 0 };
    peerAudio.set(clientId, entry);
    updatePannerPosition(clientId);
    return entry;
  }

  function cleanupPeerAudio(clientId) {
    const entry = peerAudio.get(clientId);
    if (!entry) return;
    try {
      entry.gain.disconnect();
      entry.panner.disconnect();
    } catch {}
    peerAudio.delete(clientId);
  }

  function handleIncomingAudio(arrayBuffer) {
    if (deafened || !audioCtx || arrayBuffer.byteLength < 4) return;
    const view = new Uint8Array(arrayBuffer);
    const slot = view[0];
    const flag = view[1];
    const clientId = slotToClient.get(slot);
    if (!clientId || clientId === myClientId) return;

    const payload = view.subarray(2);
    let sampleRate = 16000;
    let float32;

    if (flag === CODEC_ULAW_8K || flag === CODEC_ULAW_16K) {
      sampleRate = flag === CODEC_ULAW_8K ? 8000 : 16000;
      float32 = new Float32Array(payload.length);
      for (let i = 0; i < payload.length; i++) {
        float32[i] = ULAW_DECODE_TABLE[payload[i]];
      }
    } else if (flag === CODEC_PCM_16K) {
      sampleRate = 16000;
      const sampleCount = Math.floor(payload.byteLength / 2);
      if (sampleCount <= 0) return;
      const int16 = new Int16Array(payload.buffer, payload.byteOffset, sampleCount);
      float32 = new Float32Array(sampleCount);
      for (let i = 0; i < sampleCount; i++) {
        float32[i] = int16[i] / 32768;
      }
    } else {
      return;
    }

    if (!float32.length) return;
    const node = ensurePeerAudio(clientId);
    const buf = audioCtx.createBuffer(1, float32.length, sampleRate);
    buf.copyToChannel(float32, 0);

    const src = audioCtx.createBufferSource();
    src.buffer = buf;
    src.connect(node.gain);

    const now = audioCtx.currentTime;
    // Adaptive low-latency jitter buffer: ~38ms lead on underrun, clamp drift above 130ms
    if (node.nextTime < now + 0.008 || node.nextTime > now + 0.13) {
      node.nextTime = now + 0.038;
    }
    src.start(node.nextTime);
    node.nextTime += buf.duration;
  }

  function resampleFloat(input, inRate, outRate) {
    if (inRate === outRate) return input;
    const ratio = inRate / outRate;
    const outLen = Math.floor(input.length / ratio);
    const out = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const start = Math.floor(i * ratio);
      const end = Math.min(input.length, Math.floor((i + 1) * ratio));
      let sum = 0;
      let count = 0;
      for (let j = start; j < end; j++) {
        sum += input[j];
        count++;
      }
      out[i] = count ? sum / count : 0;
    }
    return out;
  }

  function encodePacket(samples) {
    const mode = QUALITY_MODES[qualityKey];
    if (mode.flag === CODEC_PCM_16K) {
      const out = new Uint8Array(1 + samples.length * 2);
      out[0] = CODEC_PCM_16K;
      const view = new DataView(out.buffer);
      for (let i = 0; i < samples.length; i++) {
        const s = Math.max(-1, Math.min(1, samples[i]));
        view.setInt16(1 + i * 2, s < 0 ? s * 32768 : s * 32767, true);
      }
      return out.buffer;
    }
    const out = new Uint8Array(1 + samples.length);
    out[0] = mode.flag;
    for (let i = 0; i < samples.length; i++) {
      out[1 + i] = encodeULawSample(samples[i]);
    }
    return out.buffer;
  }

  function handleMicSamples(floatSamples, inputRate) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    let sumSq = 0;
    for (let i = 0; i < floatSamples.length; i++) {
      sumSq += floatSamples[i] * floatSamples[i];
    }
    const rms = Math.sqrt(sumSq / floatSamples.length);
    const now = performance.now();
    const isNowSpeaking = !muted && !deafened && rms > VAD_THRESHOLD;
    if (isNowSpeaking) lastSpeechAt = now;
    const heldSpeaking = !muted && !deafened && now - lastSpeechAt < VAD_HOLD_MS;

    if (heldSpeaking !== speaking) {
      speaking = heldSpeaking;
      const me = peers.get(myClientId);
      if (me) me.speaking = speaking;
      sendState({ speaking });
      render();
    }

    if (muted || deafened || !heldSpeaking) return;
    // Drop stale audio instead of queuing up latency on congested connections
    if (ws.bufferedAmount > MAX_BUFFERED_BYTES) return;

    const mode = QUALITY_MODES[qualityKey];
    const resampled = resampleFloat(floatSamples, inputRate, mode.rate);
    if (resampled.length > 0) {
      ws.send(encodePacket(resampled));
    }
  }

  async function startMicrophone() {
    stopMicrophone();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      listenOnly = true;
      muted = true;
      showNotice(
        "LISTEN-ONLY: Browser blocked microphone on non-HTTPS origin. Use HTTPS, localhost, or add this origin to chrome://flags/#unsafely-treat-insecure-origin-as-secure."
      );
      return;
    }

    const audioConstraints = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
    };
    if (selectedInputId) {
      audioConstraints.deviceId = { exact: selectedInputId };
    }

    try {
      mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraints,
        video: false,
      });
    } catch {
      // If a saved deviceId was unplugged, retry with system default
      if (selectedInputId) {
        selectedInputId = "";
        localStorage.removeItem("perlica-voice-input");
        return startMicrophone();
      }
      listenOnly = true;
      muted = true;
      showNotice("LISTEN-ONLY: Microphone permission denied or unavailable.");
      return;
    }

    listenOnly = false;
    showNotice("");
    await refreshDevices();
    const ctx = ensureAudioContext();
    captureSource = ctx.createMediaStreamSource(mediaStream);

    if (ctx.audioWorklet) {
      try {
        const workletCode = `
          class PerlicaCapture extends AudioWorkletProcessor {
            constructor() {
              super();
              this._buf = new Float32Array(512);
              this._pos = 0;
            }
            process(inputs) {
              const ch = inputs[0] && inputs[0][0];
              if (!ch) return true;
              for (let i = 0; i < ch.length; i++) {
                this._buf[this._pos++] = ch[i];
                if (this._pos >= this._buf.length) {
                  this.port.postMessage(this._buf.slice(0));
                  this._pos = 0;
                }
              }
              return true;
            }
          }
          registerProcessor("perlica-capture", PerlicaCapture);
        `;
        workletUrl = URL.createObjectURL(new Blob([workletCode], { type: "application/javascript" }));
        await ctx.audioWorklet.addModule(workletUrl);
        captureNode = new AudioWorkletNode(ctx, "perlica-capture");
        captureNode.port.onmessage = (e) => handleMicSamples(e.data, ctx.sampleRate);
        captureSource.connect(captureNode);
        return;
      } catch {}
    }

    const proc = ctx.createScriptProcessor(512, 1, 1);
    proc.onaudioprocess = (e) => {
      handleMicSamples(e.inputBuffer.getChannelData(0), ctx.sampleRate);
    };
    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;
    captureSource.connect(proc);
    proc.connect(silentGain);
    silentGain.connect(ctx.destination);
    captureNode = proc;
  }

  function stopMicrophone() {
    try {
      if (captureNode) {
        captureNode.disconnect();
        captureNode = null;
      }
      if (captureSource) {
        captureSource.disconnect();
        captureSource = null;
      }
      if (workletUrl) {
        URL.revokeObjectURL(workletUrl);
        workletUrl = null;
      }
      if (mediaStream) {
        mediaStream.getTracks().forEach((t) => t.stop());
        mediaStream = null;
      }
    } catch {}
    speaking = false;
  }

  function syncPeersFromArray(arr) {
    const next = new Map();
    const nextSlots = new Map();
    for (const p of arr || []) {
      next.set(p.client_id, p);
      nextSlots.set(p.slot, p.client_id);
      if (!localPositions.has(p.client_id)) {
        localPositions.set(p.client_id, { x: p.x || 0, y: p.y || 0 });
      }
    }
    for (const cid of Array.from(peerAudio.keys())) {
      if (!next.has(cid)) cleanupPeerAudio(cid);
    }
    peers = next;
    slotToClient = nextSlots;
    updateAllPanners();
    render();
  }

  function updateButtons() {
    joinBtn.textContent = connected || wantConnected ? "Disconnect" : "Join Voice";
    joinBtn.classList.toggle("btn-danger-outline", connected || wantConnected);
    joinBtn.classList.toggle("btn-primary", !(connected || wantConnected));

    muteBtn.disabled = !connected || listenOnly;
    deafenBtn.disabled = !connected;
    resetPosBtn.disabled = !connected;

    muteBtn.classList.toggle("is-active-warn", muted);
    deafenBtn.classList.toggle("is-active-warn", deafened);
    spatialBtn.classList.toggle("is-on", spatialEnabled);

    muteLabel.textContent = listenOnly ? "NO MIC" : muted ? "UNMUTE" : "MUTE";
    deafenLabel.textContent = deafened ? "UNDEAFEN" : "DEAFEN";
    spatialLabel.textContent = spatialEnabled ? "SPATIAL ON" : "SPATIAL OFF";

    if (liveDot) {
      liveDot.classList.toggle("is-live", connected);
    }

    if (miniBar) {
      miniBar.hidden = !connected || activeView === "voice";
      if (miniText) {
        const pingTxt = lastRttMs !== null ? ` · ${lastRttMs}ms` : "";
        miniText.textContent = `VOICE · ${peers.size}${pingTxt}`;
      }
      if (miniMuteBtn) {
        miniMuteBtn.textContent = muted ? "UNMUTE" : "MUTE";
        miniMuteBtn.classList.toggle("is-warn", muted);
      }
      if (miniDeafenBtn) {
        miniDeafenBtn.textContent = deafened ? "UNDEAF" : "DEAF";
        miniDeafenBtn.classList.toggle("is-warn", deafened);
      }
    }
  }

  function renderStage() {
    stageEl.querySelectorAll(".voice-node").forEach((n) => n.remove());
    if (stageEmpty) stageEmpty.hidden = connected && peers.size > 0;
    if (!connected) return;

    for (const peer of peers.values()) {
      const pos = getPeerPos(peer);
      const isMe = peer.client_id === myClientId;
      const pctX = 50 + pos.x * 42;
      const pctY = 50 + pos.y * 42;
      const node = document.createElement("button");
      node.type = "button";
      node.className = `voice-node ${isMe ? "is-me" : ""} ${peer.speaking ? "is-speaking" : ""} ${peer.muted || peer.deafened ? "is-muted" : ""}`;
      node.style.left = `${pctX}%`;
      node.style.top = `${pctY}%`;
      node.dataset.clientId = peer.client_id;
      node.innerHTML = `
        <span class="voice-avatar mono">${esc(initials(peer.name))}</span>
        <span class="voice-node-name">${esc(peer.name)}${isMe ? " (You)" : ""}</span>
        ${peer.deafened ? `<span class="voice-node-tag mono">DEAF</span>` : peer.muted ? `<span class="voice-node-tag mono">MUTED</span>` : ""}
      `;
      node.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        node.setPointerCapture(e.pointerId);
        dragState = { clientId: peer.client_id, pointerId: e.pointerId, el: node };
      });
      stageEl.appendChild(node);
    }
  }

  function renderRoster() {
    peerCountEl.textContent = String(peers.size);
    if (!peers.size) {
      peerListEl.innerHTML = `<div class="voice-roster-empty mono">${connected ? "Waiting for teammates..." : "No one connected yet."}</div>`;
      return;
    }

    const list = Array.from(peers.values()).sort((a, b) => {
      if (a.client_id === myClientId) return -1;
      if (b.client_id === myClientId) return 1;
      return a.name.localeCompare(b.name);
    });

    peerListEl.innerHTML = list
      .map((peer) => {
        const isMe = peer.client_id === myClientId;
        const vol = Math.round((peerVolumes.has(peer.client_id) ? peerVolumes.get(peer.client_id) : 1.0) * 100);
        const stateTag = peer.deafened ? "DEAFENED" : peer.muted ? "MUTED" : peer.speaking ? "SPEAKING" : "IDLE";
        return `
          <div class="voice-peer-row ${peer.speaking ? "is-speaking" : ""}">
            <div class="voice-peer-top">
              <span class="voice-peer-avatar mono">${esc(initials(peer.name))}</span>
              <div class="voice-peer-info">
                <strong class="voice-peer-name">${esc(peer.name)}${isMe ? " (You)" : ""}</strong>
                <span class="mono voice-peer-state">${stateTag}</span>
              </div>
              ${!isMe ? `<span class="mono voice-vol-val">${vol}%</span>` : ""}
            </div>
            ${!isMe ? `<input type="range" class="insp-slider voice-vol-slider" min="0" max="200" value="${vol}" data-vol-peer="${esc(peer.client_id)}" aria-label="Volume for ${esc(peer.name)}" />` : ""}
          </div>
        `;
      })
      .join("");

    peerListEl.querySelectorAll("[data-vol-peer]").forEach((slider) => {
      slider.addEventListener("input", () => {
        const cid = slider.dataset.volPeer;
        const val = Number(slider.value) / 100;
        peerVolumes.set(cid, val);
        const label = slider.closest(".voice-peer-row")?.querySelector(".voice-vol-val");
        if (label) label.textContent = `${slider.value}%`;
        updatePannerPosition(cid);
      });
    });
  }

  function render() {
    updateButtons();
    updateLatencyLabel();
    renderStage();
    renderRoster();
  }

  stageEl.addEventListener("pointermove", (e) => {
    if (!dragState || e.pointerId !== dragState.pointerId) return;
    const rect = stageEl.getBoundingClientRect();
    const nx = Math.max(-1, Math.min(1, ((e.clientX - rect.left) / rect.width - 0.5) / 0.42));
    const ny = Math.max(-1, Math.min(1, ((e.clientY - rect.top) / rect.height - 0.5) / 0.42));
    localPositions.set(dragState.clientId, { x: nx, y: ny });
    const peer = peers.get(dragState.clientId);
    if (peer) {
      peer.x = nx;
      peer.y = ny;
    }
    dragState.el.style.left = `${50 + nx * 42}%`;
    dragState.el.style.top = `${50 + ny * 42}%`;
    if (dragState.clientId === myClientId) {
      updateAllPanners();
    } else {
      updatePannerPosition(dragState.clientId);
    }
  });

  stageEl.addEventListener("pointerup", (e) => {
    if (!dragState || e.pointerId !== dragState.pointerId) return;
    const { clientId } = dragState;
    dragState = null;
    if (clientId === myClientId) {
      const pos = localPositions.get(clientId);
      if (pos) sendState({ x: pos.x, y: pos.y });
    }
  });

  function startPingLoop() {
    clearInterval(pingTimer);
    const sendPing = () => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: "ping", t: Math.round(performance.now()) }));
        } catch {}
      }
    };
    sendPing();
    pingTimer = setInterval(sendPing, 3000);
  }

  function openSocket() {
    const proto = window.location.protocol === "https:" ? "wss" : "ws";
    const pid = window.PERLICA_PROJECT_ID || 1;
    ws = new WebSocket(`${proto}://${window.location.host}/ws/voice?project_id=${pid}`);
    ws.binaryType = "arraybuffer";

    ws.addEventListener("open", () => {
      connected = true;
      statusText.textContent = listenOnly ? "LISTEN" : "LIVE";
      startPingLoop();
      sendState();
      render();
    });

    ws.addEventListener("message", (event) => {
      if (event.data instanceof ArrayBuffer) {
        handleIncomingAudio(event.data);
        return;
      }
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (msg.type === "pong" && typeof msg.t === "number") {
        lastRttMs = Math.max(1, Math.round(performance.now() - msg.t));
        updateLatencyLabel();
        updateButtons();
      } else if (msg.type === "init") {
        myClientId = msg.client_id;
        mySlot = msg.slot;
        syncPeersFromArray(msg.peers);
      } else if (msg.type === "peers") {
        syncPeersFromArray(msg.peers);
      } else if (msg.type === "peer_update" && msg.peer) {
        const p = msg.peer;
        peers.set(p.client_id, p);
        slotToClient.set(p.slot, p.client_id);
        if (p.client_id !== myClientId && (!dragState || dragState.clientId !== p.client_id)) {
          localPositions.set(p.client_id, { x: p.x || 0, y: p.y || 0 });
        }
        updatePannerPosition(p.client_id);
        render();
      }
    });

    ws.addEventListener("close", () => {
      clearInterval(pingTimer);
      connected = false;
      ws = null;
      lastRttMs = null;
      for (const cid of Array.from(peerAudio.keys())) {
        cleanupPeerAudio(cid);
      }
      peers.clear();
      slotToClient.clear();
      if (wantConnected) {
        statusText.textContent = "RECONNECTING";
        render();
        clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(() => {
          if (wantConnected) openSocket();
        }, 1500);
      } else {
        leaveVoice(true);
      }
    });
  }

  async function joinVoice() {
    if (connected || wantConnected) return;
    wantConnected = true;
    ensureAudioContext();
    statusText.textContent = "CONNECTING";
    await startMicrophone();
    if (!wantConnected) return;
    openSocket();
  }

  function leaveVoice(fromClose = false) {
    wantConnected = false;
    clearTimeout(reconnectTimer);
    clearInterval(pingTimer);
    if (ws) {
      const old = ws;
      ws = null;
      if (!fromClose && (old.readyState === WebSocket.OPEN || old.readyState === WebSocket.CONNECTING)) {
        old.close();
      }
    }
    stopMicrophone();
    for (const cid of Array.from(peerAudio.keys())) {
      cleanupPeerAudio(cid);
    }
    connected = false;
    myClientId = null;
    mySlot = 0;
    speaking = false;
    lastRttMs = null;
    peers.clear();
    slotToClient.clear();
    localPositions.clear();
    statusText.textContent = "OFFLINE";
    render();
  }

  function toggleMute() {
    if (!connected || listenOnly) return;
    if (deafened) {
      deafened = false;
      muted = false;
    } else {
      muted = !muted;
    }
    if (muted) speaking = false;
    const me = peers.get(myClientId);
    if (me) {
      me.muted = muted;
      me.deafened = deafened;
      me.speaking = speaking;
    }
    updateAllPanners();
    sendState();
    render();
  }

  function toggleDeafen() {
    if (!connected) return;
    if (!deafened) {
      prevMutedBeforeDeafen = muted;
      deafened = true;
      muted = true;
      speaking = false;
    } else {
      deafened = false;
      muted = listenOnly ? true : prevMutedBeforeDeafen;
    }
    const me = peers.get(myClientId);
    if (me) {
      me.muted = muted;
      me.deafened = deafened;
      me.speaking = speaking;
    }
    updateAllPanners();
    sendState();
    render();
  }

  // --- Device & quality selector wiring ---
  if (qualitySelect) {
    qualitySelect.value = qualityKey;
    qualitySelect.addEventListener("change", () => {
      qualityKey = QUALITY_MODES[qualitySelect.value] ? qualitySelect.value : "balanced";
      localStorage.setItem("perlica-voice-quality", qualityKey);
      updateLatencyLabel();
    });
  }

  if (inputSelect) {
    inputSelect.addEventListener("change", async () => {
      selectedInputId = inputSelect.value || "";
      if (selectedInputId) localStorage.setItem("perlica-voice-input", selectedInputId);
      else localStorage.removeItem("perlica-voice-input");
      if (connected || wantConnected) {
        await startMicrophone();
        render();
      }
    });
  }

  if (outputSelect) {
    outputSelect.addEventListener("change", async () => {
      selectedOutputId = outputSelect.value || "";
      if (selectedOutputId) localStorage.setItem("perlica-voice-output", selectedOutputId);
      else localStorage.removeItem("perlica-voice-output");
      await applyOutputDevice();
    });
  }

  if (refreshDevsBtn) {
    refreshDevsBtn.addEventListener("click", refreshDevices);
  }

  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
    navigator.mediaDevices.addEventListener("devicechange", refreshDevices);
  }

  joinBtn.addEventListener("click", () => {
    if (connected || wantConnected) leaveVoice();
    else joinVoice();
  });
  muteBtn.addEventListener("click", toggleMute);
  deafenBtn.addEventListener("click", toggleDeafen);
  spatialBtn.addEventListener("click", () => {
    spatialEnabled = !spatialEnabled;
    updateAllPanners();
    render();
  });
  resetPosBtn.addEventListener("click", () => {
    localPositions.clear();
    for (const p of peers.values()) {
      localPositions.set(p.client_id, {
        x: p.client_id === myClientId ? 0 : p.x || 0,
        y: p.client_id === myClientId ? 0 : p.y || 0,
      });
    }
    sendState({ x: 0, y: 0 });
    updateAllPanners();
    render();
  });

  if (miniMuteBtn) miniMuteBtn.addEventListener("click", toggleMute);
  if (miniDeafenBtn) miniDeafenBtn.addEventListener("click", toggleDeafen);
  if (miniLeaveBtn) miniLeaveBtn.addEventListener("click", () => leaveVoice());

  window.addEventListener("perlica:viewchange", (e) => {
    activeView = e.detail?.view === "voice";
    if (activeView) refreshDevices();
    updateButtons();
  });

  window.addEventListener("perlica:projectchange", () => {
    if (connected || wantConnected) {
      leaveVoice();
      joinVoice();
    }
  });

  refreshDevices();
  render();
})();
