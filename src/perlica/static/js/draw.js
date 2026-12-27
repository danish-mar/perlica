(() => {
  const canvas = document.getElementById("drawCanvas");
  const wrap = document.getElementById("drawCanvasWrap");
  const cursorsLayer = document.getElementById("drawCursors");
  const statusText = document.getElementById("drawStatusText");
  const textInput = document.getElementById("inlineTextInput");
  if (!canvas || !wrap) return;

  const ctx = canvas.getContext("2d");

  let ws = null;
  let reconnectTimer = null;
  let active = false;

  // Tool & style state
  let tool = "pen";
  let colorMode = "accent";
  let fillColor = "none";
  let strokeWidth = 4;
  let isRough = true;
  let opacity = 1;

  // Infinite camera state
  let panX = 0;
  let panY = 0;
  let zoom = 1;

  // Board data
  let elements = [];
  let myIds = [];
  let remoteActive = new Map(); // client_id -> live in-progress element
  let remoteCursors = new Map(); // client_id -> { x, y, name, color, seen }

  // Interaction state
  let drawing = null;
  let panning = null;
  let moving = null; // { id, lastX, lastY }
  let pendingTextWorld = null;
  let lastLiveSent = 0;
  let lastCursorSent = 0;

  function resolveColor(mode) {
    if (mode === "accent") {
      return getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#fffa00";
    }
    return mode;
  }

  function genId() {
    if (crypto.randomUUID) return crypto.randomUUID();
    return `el-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  }

  // Deterministic pseudo-random jitter for Excalidraw hand-drawn feel
  function hashSeed(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i += 1) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function jitter(seed, idx, amp = 1.6) {
    const x = Math.sin(seed * 0.0001 + idx * 12.9898) * 43758.5453;
    return ((x - Math.floor(x)) * 2 - 1) * amp;
  }

  function screenToWorld(sx, sy) {
    return { x: (sx - panX) / zoom, y: (sy - panY) / zoom };
  }

  function worldToScreen(wx, wy) {
    return { x: wx * zoom + panX, y: wy * zoom + panY };
  }

  function resizeCanvas() {
    const rect = wrap.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    canvas.style.width = `${rect.width}px`;
    canvas.style.height = `${rect.height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    redraw();
  }

  function strokeSketchLine(x1, y1, x2, y2, seed, idx, rough) {
    if (!rough) {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      return;
    }
    const mx = (x1 + x2) / 2 + jitter(seed, idx + 1, 2.2);
    const my = (y1 + y2) / 2 + jitter(seed, idx + 2, 2.2);
    ctx.beginPath();
    ctx.moveTo(x1 + jitter(seed, idx + 3, 1.2), y1 + jitter(seed, idx + 4, 1.2));
    ctx.quadraticCurveTo(mx, my, x2 + jitter(seed, idx + 5, 1.2), y2 + jitter(seed, idx + 6, 1.2));
    ctx.stroke();
  }

  function drawElement(el) {
    ctx.save();
    ctx.globalAlpha = typeof el.opacity === "number" ? el.opacity : 1;
    ctx.strokeStyle = el.color || "#fffa00";
    ctx.fillStyle = el.fill && el.fill !== "none" ? el.fill : "transparent";
    ctx.lineWidth = el.width || 4;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    const rough = el.rough !== false;
    const seed = hashSeed(el.id || "s");

    if (el.kind === "pen" && Array.isArray(el.points) && el.points.length) {
      ctx.beginPath();
      ctx.moveTo(el.points[0].x, el.points[0].y);
      for (let i = 1; i < el.points.length - 1; i += 1) {
        const xc = (el.points[i].x + el.points[i + 1].x) / 2;
        const yc = (el.points[i].y + el.points[i + 1].y) / 2;
        ctx.quadraticCurveTo(el.points[i].x, el.points[i].y, xc, yc);
      }
      const last = el.points[el.points.length - 1];
      ctx.lineTo(last.x, last.y);
      ctx.stroke();
    } else if (el.kind === "rect") {
      if (el.fill && el.fill !== "none") {
        ctx.fillRect(el.x, el.y, el.w, el.h);
      }
      strokeSketchLine(el.x, el.y, el.x + el.w, el.y, seed, 10, rough);
      strokeSketchLine(el.x + el.w, el.y, el.x + el.w, el.y + el.h, seed, 20, rough);
      strokeSketchLine(el.x + el.w, el.y + el.h, el.x, el.y + el.h, seed, 30, rough);
      strokeSketchLine(el.x, el.y + el.h, el.x, el.y, seed, 40, rough);
    } else if (el.kind === "diamond") {
      const cx = el.x + el.w / 2;
      const cy = el.y + el.h / 2;
      const top = [cx, el.y];
      const right = [el.x + el.w, cy];
      const bot = [cx, el.y + el.h];
      const left = [el.x, cy];
      if (el.fill && el.fill !== "none") {
        ctx.beginPath();
        ctx.moveTo(top[0], top[1]);
        ctx.lineTo(right[0], right[1]);
        ctx.lineTo(bot[0], bot[1]);
        ctx.lineTo(left[0], left[1]);
        ctx.closePath();
        ctx.fill();
      }
      strokeSketchLine(top[0], top[1], right[0], right[1], seed, 10, rough);
      strokeSketchLine(right[0], right[1], bot[0], bot[1], seed, 20, rough);
      strokeSketchLine(bot[0], bot[1], left[0], left[1], seed, 30, rough);
      strokeSketchLine(left[0], left[1], top[0], top[1], seed, 40, rough);
    } else if (el.kind === "ellipse") {
      ctx.beginPath();
      ctx.ellipse(
        el.x + el.w / 2,
        el.y + el.h / 2,
        Math.abs(el.w / 2),
        Math.abs(el.h / 2),
        0,
        0,
        Math.PI * 2
      );
      if (el.fill && el.fill !== "none") ctx.fill();
      ctx.stroke();
      if (rough && Math.abs(el.w) > 8) {
        ctx.beginPath();
        ctx.ellipse(
          el.x + el.w / 2 + jitter(seed, 5, 1.5),
          el.y + el.h / 2 + jitter(seed, 6, 1.5),
          Math.abs(el.w / 2),
          Math.abs(el.h / 2),
          jitter(seed, 7, 0.04),
          0,
          Math.PI * 2
        );
        ctx.stroke();
      }
    } else if (el.kind === "line") {
      strokeSketchLine(el.x1, el.y1, el.x2, el.y2, seed, 10, rough);
    } else if (el.kind === "arrow") {
      strokeSketchLine(el.x1, el.y1, el.x2, el.y2, seed, 10, rough);
      const angle = Math.atan2(el.y2 - el.y1, el.x2 - el.x1);
      const head = Math.max(11, (el.width || 4) * 3.3);
      strokeSketchLine(el.x2, el.y2, el.x2 - head * Math.cos(angle - Math.PI / 6), el.y2 - head * Math.sin(angle - Math.PI / 6), seed, 20, rough);
      strokeSketchLine(el.x2, el.y2, el.x2 - head * Math.cos(angle + Math.PI / 6), el.y2 - head * Math.sin(angle + Math.PI / 6), seed, 30, rough);
    } else if (el.kind === "text") {
      ctx.fillStyle = el.color || "#fffa00";
      ctx.font = `600 ${Math.max(16, (el.width || 4) * 4 + 8)}px "Space Grotesk", sans-serif`;
      ctx.textBaseline = "top";
      ctx.fillText(el.text || "", el.x, el.y);
    }
    ctx.restore();
  }

  function redraw() {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    ctx.clearRect(0, 0, w, h);

    ctx.save();
    ctx.translate(panX, panY);
    ctx.scale(zoom, zoom);

    for (const el of elements) drawElement(el);
    for (const el of remoteActive.values()) drawElement(el);
    if (drawing) drawElement(drawing);

    ctx.restore();
    document.getElementById("zoomResetBtn").textContent = `${Math.round(zoom * 100)}%`;
  }

  function renderCursors() {
    const now = Date.now();
    const html = [];
    for (const [id, c] of remoteCursors.entries()) {
      if (now - c.seen > 8000) {
        remoteCursors.delete(id);
        continue;
      }
      const sp = worldToScreen(c.x, c.y);
      html.push(
        `<div class="remote-cursor" style="transform: translate(${sp.x}px, ${sp.y}px); --cursor-color: ${c.color};">
          <span class="cursor-dot"></span>
          <span class="cursor-name mono">${String(c.name).replaceAll("<", "&lt;")}</span>
        </div>`
      );
    }
    cursorsLayer.innerHTML = html.join("");
  }

  function hitTest(wx, wy) {
    for (let i = elements.length - 1; i >= 0; i -= 1) {
      const el = elements[i];
      const pad = 12 / zoom;
      if (el.kind === "pen" && el.points) {
        if (el.points.some((p) => Math.hypot(p.x - wx, p.y - wy) < pad)) return el;
      } else if (el.kind === "rect" || el.kind === "diamond" || el.kind === "ellipse") {
        const minX = Math.min(el.x, el.x + el.w) - pad;
        const maxX = Math.max(el.x, el.x + el.w) + pad;
        const minY = Math.min(el.y, el.y + el.h) - pad;
        const maxY = Math.max(el.y, el.y + el.h) + pad;
        if (wx >= minX && wx <= maxX && wy >= minY && wy <= maxY) return el;
      } else if (el.kind === "line" || el.kind === "arrow") {
        const minX = Math.min(el.x1, el.x2) - pad;
        const maxX = Math.max(el.x1, el.x2) + pad;
        const minY = Math.min(el.y1, el.y2) - pad;
        const maxY = Math.max(el.y1, el.y2) + pad;
        if (wx >= minX && wx <= maxX && wy >= minY && wy <= maxY) return el;
      } else if (el.kind === "text") {
        const tw = (el.text || "").length * 14 + 16;
        if (wx >= el.x - pad && wx <= el.x + tw && wy >= el.y - pad && wy <= el.y + 36) return el;
      }
    }
    return null;
  }

  function shiftElement(el, dx, dy) {
    if (el.kind === "pen" && el.points) {
      el.points = el.points.map((p) => ({ x: p.x + dx, y: p.y + dy }));
    } else if (el.kind === "line" || el.kind === "arrow") {
      el.x1 += dx;
      el.y1 += dy;
      el.x2 += dx;
      el.y2 += dy;
    } else {
      el.x += dx;
      el.y += dy;
    }
  }

  function sendWS(payload) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  function streamLive(el, force = false) {
    const now = Date.now();
    if (!force && now - lastLiveSent < 28) return;
    lastLiveSent = now;
    sendWS({ type: "live_element", element: el });
  }

  function updatePeerLabel(count) {
    statusText.textContent = count === 1 ? "1 ONLINE" : `${count} ONLINE`;
  }

  function connectWS() {
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
    const proto = window.location.protocol === "https:" ? "wss" : "ws";
    const pid = window.PERLICA_PROJECT_ID || 1;
    ws = new WebSocket(`${proto}://${window.location.host}/ws/draw?project_id=${pid}`);
    statusText.textContent = "CONNECTING";

    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(event.data);
      if (msg.type === "init") {
        elements = Array.isArray(msg.elements) ? msg.elements : [];
        updatePeerLabel((msg.peers || []).length);
        redraw();
      } else if (msg.type === "presence") {
        const peerIds = new Set((msg.peers || []).map((p) => p.client_id));
        for (const cid of remoteActive.keys()) {
          if (!peerIds.has(cid)) remoteActive.delete(cid);
        }
        updatePeerLabel((msg.peers || []).length);
        redraw();
      } else if (msg.type === "live_element" && msg.client_id && msg.element) {
        remoteActive.set(msg.client_id, msg.element);
        redraw();
      } else if (msg.type === "add_element" && msg.element) {
        if (msg.client_id) remoteActive.delete(msg.client_id);
        const idx = elements.findIndex((e) => e.id === msg.element.id);
        if (idx >= 0) elements[idx] = msg.element;
        else elements.push(msg.element);
        redraw();
      } else if (msg.type === "delete_element") {
        elements = elements.filter((e) => e.id !== msg.id);
        redraw();
      } else if (msg.type === "clear_board") {
        elements = [];
        myIds = [];
        remoteActive.clear();
        redraw();
      } else if (msg.type === "cursor") {
        remoteCursors.set(msg.client_id, {
          x: msg.x,
          y: msg.y,
          name: msg.name || "Peer",
          color: msg.color || "#fffa00",
          seen: Date.now(),
        });
        renderCursors();
      }
    });

    ws.addEventListener("close", () => {
      statusText.textContent = "OFFLINE";
      if (active) {
        clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(connectWS, 2000);
      }
    });
  }

  function getScreenPoint(e) {
    const rect = canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  function commitElement(el) {
    const idx = elements.findIndex((item) => item.id === el.id);
    if (idx >= 0) elements[idx] = el;
    else {
      elements.push(el);
      myIds.push(el.id);
    }
    sendWS({ type: "add_element", element: el });
    redraw();
  }

  function setTool(next) {
    tool = next;
    document.querySelectorAll("[data-tool]").forEach((b) =>
      b.classList.toggle("is-active", b.dataset.tool === tool)
    );
    canvas.style.cursor =
      tool === "hand" ? "grab" :
      tool === "select" ? "default" :
      tool === "eraser" ? "cell" :
      tool === "text" ? "text" : "crosshair";
  }

  function commitInlineText() {
    if (textInput.hidden || !pendingTextWorld) return;
    const val = textInput.value.trim();
    const wp = pendingTextWorld;
    textInput.hidden = true;
    textInput.value = "";
    pendingTextWorld = null;
    if (val) {
      commitElement({
        id: genId(),
        kind: "text",
        x: wp.x,
        y: wp.y,
        text: val,
        color: resolveColor(colorMode),
        width: strokeWidth,
        opacity,
      });
    }
  }

  textInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commitInlineText();
    } else if (e.key === "Escape") {
      textInput.hidden = true;
      textInput.value = "";
      pendingTextWorld = null;
    }
  });
  textInput.addEventListener("blur", commitInlineText);

  canvas.addEventListener("pointerdown", (e) => {
    commitInlineText();
    const sp = getScreenPoint(e);
    const wp = screenToWorld(sp.x, sp.y);

    if (e.button === 1 || tool === "hand") {
      canvas.setPointerCapture(e.pointerId);
      panning = { startX: sp.x - panX, startY: sp.y - panY };
      canvas.style.cursor = "grabbing";
      return;
    }

    canvas.setPointerCapture(e.pointerId);
    const color = resolveColor(colorMode);

    if (tool === "eraser") {
      const hit = hitTest(wp.x, wp.y);
      if (hit) {
        elements = elements.filter((el) => el.id !== hit.id);
        myIds = myIds.filter((id) => id !== hit.id);
        sendWS({ type: "delete_element", id: hit.id });
        redraw();
      }
      return;
    }

    if (tool === "select") {
      const hit = hitTest(wp.x, wp.y);
      if (hit) {
        moving = { el: hit, lastX: wp.x, lastY: wp.y };
      } else {
        panning = { startX: sp.x - panX, startY: sp.y - panY };
      }
      return;
    }

    if (tool === "text") {
      pendingTextWorld = wp;
      textInput.style.left = `${sp.x}px`;
      textInput.style.top = `${sp.y}px`;
      textInput.style.color = color;
      textInput.hidden = false;
      textInput.value = "";
      requestAnimationFrame(() => textInput.focus());
      return;
    }

    const base = {
      id: genId(),
      kind: tool,
      color,
      fill: fillColor,
      width: strokeWidth,
      rough: isRough,
      opacity,
    };

    if (tool === "pen") {
      drawing = { ...base, points: [wp] };
    } else if (tool === "rect" || tool === "diamond" || tool === "ellipse") {
      drawing = { ...base, x: wp.x, y: wp.y, w: 0, h: 0 };
    } else if (tool === "line" || tool === "arrow") {
      drawing = { ...base, x1: wp.x, y1: wp.y, x2: wp.x, y2: wp.y };
    }
    streamLive(drawing, true);
    redraw();
  });

  canvas.addEventListener("pointermove", (e) => {
    const sp = getScreenPoint(e);
    const wp = screenToWorld(sp.x, sp.y);

    const now = Date.now();
    if (now - lastCursorSent > 40) {
      lastCursorSent = now;
      sendWS({ type: "cursor", x: Math.round(wp.x), y: Math.round(wp.y), color: resolveColor(colorMode) });
    }

    if (panning) {
      panX = sp.x - panning.startX;
      panY = sp.y - panning.startY;
      redraw();
      renderCursors();
      return;
    }

    if (moving) {
      shiftElement(moving.el, wp.x - moving.lastX, wp.y - moving.lastY);
      moving.lastX = wp.x;
      moving.lastY = wp.y;
      streamLive(moving.el);
      redraw();
      return;
    }

    if (!drawing) return;
    if (drawing.kind === "pen") {
      drawing.points.push(wp);
    } else if (drawing.kind === "rect" || drawing.kind === "diamond" || drawing.kind === "ellipse") {
      drawing.w = wp.x - drawing.x;
      drawing.h = wp.y - drawing.y;
    } else if (drawing.kind === "line" || drawing.kind === "arrow") {
      drawing.x2 = wp.x;
      drawing.y2 = wp.y;
    }
    streamLive(drawing);
    redraw();
  });

  const finishPointer = () => {
    if (panning) {
      panning = null;
      setTool(tool);
      return;
    }
    if (moving) {
      const moved = moving.el;
      moving = null;
      commitElement(moved);
      return;
    }
    if (!drawing) return;
    const finished = drawing;
    drawing = null;
    commitElement(finished);
  };

  canvas.addEventListener("pointerup", finishPointer);
  canvas.addEventListener("pointercancel", finishPointer);

  // Wheel zoom toward pointer
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const sp = getScreenPoint(e);
      const factor = e.deltaY < 0 ? 1.1 : 0.9;
      const nextZoom = Math.min(3.5, Math.max(0.35, zoom * factor));
      panX = sp.x - ((sp.x - panX) / zoom) * nextZoom;
      panY = sp.y - ((sp.y - panY) / zoom) * nextZoom;
      zoom = nextZoom;
      redraw();
      renderCursors();
    },
    { passive: false }
  );

  // Toolbar bindings
  document.querySelectorAll("[data-tool]").forEach((btn) =>
    btn.addEventListener("click", () => setTool(btn.dataset.tool))
  );

  document.querySelectorAll("[data-color]").forEach((btn) => {
    btn.addEventListener("click", () => {
      colorMode = btn.dataset.color;
      document.querySelectorAll("[data-color]").forEach((b) =>
        b.classList.toggle("is-active", b.dataset.color === colorMode)
      );
    });
  });

  document.querySelectorAll("[data-fill]").forEach((btn) => {
    btn.addEventListener("click", () => {
      fillColor = btn.dataset.fill;
      document.querySelectorAll("[data-fill]").forEach((b) =>
        b.classList.toggle("is-active", b.dataset.fill === fillColor)
      );
    });
  });

  document.querySelectorAll("[data-width]").forEach((btn) => {
    btn.addEventListener("click", () => {
      strokeWidth = Number(btn.dataset.width) || 4;
      document.querySelectorAll("[data-width]").forEach((b) =>
        b.classList.toggle("is-active", Number(b.dataset.width) === strokeWidth)
      );
    });
  });

  document.querySelectorAll("[data-rough]").forEach((btn) => {
    btn.addEventListener("click", () => {
      isRough = btn.dataset.rough === "1";
      document.querySelectorAll("[data-rough]").forEach((b) =>
        b.classList.toggle("is-active", (b.dataset.rough === "1") === isRough)
      );
    });
  });

  document.getElementById("drawOpacity").addEventListener("input", (e) => {
    opacity = Number(e.target.value) / 100;
    document.getElementById("opacityVal").textContent = `${e.target.value}%`;
  });

  const undoLast = () => {
    const lastId = myIds.pop();
    if (!lastId) return;
    elements = elements.filter((el) => el.id !== lastId);
    sendWS({ type: "delete_element", id: lastId });
    redraw();
  };

  document.getElementById("drawUndoBtn").addEventListener("click", undoLast);
  document.getElementById("drawClearBtn").addEventListener("click", () => {
    if (!window.confirm("Clear the entire draw board for everyone?")) return;
    elements = [];
    myIds = [];
    remoteActive.clear();
    sendWS({ type: "clear_board" });
    redraw();
  });

  document.getElementById("drawExportBtn").addEventListener("click", () => {
    const link = document.createElement("a");
    link.download = `perlica-board-${Date.now()}.png`;
    link.href = canvas.toDataURL("image/png");
    link.click();
  });

  document.getElementById("zoomInBtn").addEventListener("click", () => {
    zoom = Math.min(3.5, zoom * 1.15);
    redraw();
  });
  document.getElementById("zoomOutBtn").addEventListener("click", () => {
    zoom = Math.max(0.35, zoom / 1.15);
    redraw();
  });
  document.getElementById("zoomResetBtn").addEventListener("click", () => {
    zoom = 1;
    panX = 0;
    panY = 0;
    redraw();
  });

  // Excalidraw keyboard shortcuts
  document.addEventListener("keydown", (e) => {
    if (!active) return;
    if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      undoLast();
      return;
    }
    const map = { v: "select", h: "hand", p: "pen", r: "rect", d: "diamond", o: "ellipse", l: "line", a: "arrow", t: "text", e: "eraser" };
    const nextTool = map[e.key.toLowerCase()];
    if (nextTool) setTool(nextTool);
  });

  window.addEventListener("resize", () => { if (active) resizeCanvas(); });
  window.addEventListener("perlica:viewchange", (e) => {
    active = e.detail?.view === "draw";
    if (active) {
      requestAnimationFrame(resizeCanvas);
      connectWS();
    }
  });

  window.addEventListener("perlica:projectchange", () => {
    elements = [];
    myIds = [];
    remoteActive.clear();
    remoteCursors.clear();
    if (ws) {
      const old = ws;
      ws = null;
      old.close();
    }
    redraw();
    if (active) connectWS();
  });

  window.setInterval(renderCursors, 2000);

  if (window.location.pathname.startsWith("/draw")) {
    active = true;
    requestAnimationFrame(resizeCanvas);
    connectWS();
  }
})();
