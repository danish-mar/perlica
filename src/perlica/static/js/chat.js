(() => {
  const feed = document.getElementById("chatFeed");
  const form = document.getElementById("chatForm");
  const input = document.getElementById("chatInput");
  const statusText = document.getElementById("chatStatusText");
  const mentionPopup = document.getElementById("mentionPopup");
  const notifyBtn = document.getElementById("chatNotifyBtn");
  if (!feed || !form || !input) return;

  let ws = null;
  let active = false;
  let messages = [];
  let reconnectTimer = null;

  let mentionMatches = [];
  let mentionIndex = 0;
  let mentionStart = -1;

  function esc(str) {
    return String(str ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function escapeRegExp(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function getCandidates() {
    const items = [
      { type: "ALL", name: "all", meta: "Everyone (team + agents)" },
      { type: "HUMAN", name: "all-members", meta: "All team members" },
      { type: "AGENT", name: "all-agents", meta: "All AI agents" },
    ];
    const seen = new Set(["ALL:all", "HUMAN:all-members", "AGENT:all-agents"]);
    const members = Array.isArray(window.PERLICA_TEAM_DIRECTORY) ? window.PERLICA_TEAM_DIRECTORY : [];
    const agents = Array.isArray(window.PERLICA_AGENTS) ? window.PERLICA_AGENTS : [];

    for (const u of members) {
      const name = (u.display_name || "").trim();
      if (!name) continue;
      const key = `HUMAN:${name.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({ type: "HUMAN", name, meta: u.role || "TEAM" });
    }
    for (const ag of agents) {
      const name = (ag.name || "").trim();
      if (!name) continue;
      const key = `AGENT:${name.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({ type: "AGENT", name, meta: ag.owner_name ? `${ag.owner_name} · ${ag.status || "IDLE"}` : "AI" });
    }
    return items;
  }

  function getMyTargetSet() {
    const user = window.PERLICA_CURRENT_USER;
    const set = new Set();
    if (!user) return set;
    if (user.display_name) set.add(user.display_name.trim().toLowerCase());
    if (user.username) set.add(user.username.trim().toLowerCase());
    const agents = Array.isArray(window.PERLICA_AGENTS) ? window.PERLICA_AGENTS : [];
    for (const ag of agents) {
      if (ag.owner_id === user.id && ag.name) set.add(ag.name.trim().toLowerCase());
    }
    return set;
  }

  function formatBodyWithMentions(content) {
    const text = String(content ?? "");
    const candidates = getCandidates()
      .map((c) => c.name)
      .sort((a, b) => b.length - a.length);
    const mySet = getMyTargetSet();
    const user = window.PERLICA_CURRENT_USER;
    const ownsAgent =
      Boolean(user) &&
      Array.isArray(window.PERLICA_AGENTS) &&
      window.PERLICA_AGENTS.some((ag) => ag.owner_id === user.id);

    if (!candidates.length) return { html: esc(text), mentionsMe: false };

    const pattern = candidates.map((n) => escapeRegExp(n)).join("|");
    const re = new RegExp(`(?<![\\w-])@(${pattern})(?![\\w-])`, "gi");
    let mentionsMe = false;
    let out = "";
    let last = 0;
    let match;

    while ((match = re.exec(text)) !== null) {
      out += esc(text.slice(last, match.index));
      const matchedName = match[1];
      const lower = matchedName.toLowerCase();
      const isMe =
        lower === "all" ||
        lower === "all-members" ||
        (lower === "all-agents" && ownsAgent) ||
        mySet.has(lower);
      if (isMe) mentionsMe = true;
      out += `<span class="mention-pill ${isMe ? "is-me" : ""}">@${esc(matchedName)}</span>`;
      last = match.index + match[0].length;
    }
    out += esc(text.slice(last));
    return { html: out, mentionsMe };
  }

  function updateNotifyBtn() {
    if (!notifyBtn || typeof Notification === "undefined") return;
    notifyBtn.hidden = false;
    if (Notification.permission === "granted") {
      notifyBtn.textContent = "ALERTS ON";
      notifyBtn.classList.add("is-enabled");
    } else if (Notification.permission === "denied") {
      notifyBtn.textContent = "ALERTS BLOCKED";
      notifyBtn.classList.remove("is-enabled");
    } else {
      notifyBtn.textContent = "ENABLE ALERTS";
      notifyBtn.classList.remove("is-enabled");
    }
  }

  if (notifyBtn) {
    updateNotifyBtn();
    notifyBtn.addEventListener("click", async () => {
      if (typeof Notification === "undefined") return;
      if (Notification.permission === "default") {
        try {
          await Notification.requestPermission();
        } catch {}
      } else if (Notification.permission === "granted" && window.perlicaToast) {
        window.perlicaToast("Desktop alerts are already enabled.");
      }
      updateNotifyBtn();
    });
  }

  function hideMentionPopup() {
    mentionMatches = [];
    mentionIndex = 0;
    mentionStart = -1;
    if (mentionPopup) mentionPopup.hidden = true;
  }

  function renderMentionPopup() {
    if (!mentionPopup) return;
    if (!mentionMatches.length) {
      mentionPopup.hidden = true;
      return;
    }
    mentionPopup.innerHTML = mentionMatches
      .map((item, idx) => {
        const activeCls = idx === mentionIndex ? "is-active" : "";
        const kindCls = item.type === "AGENT" ? "is-agent" : "is-human";
        const kindLabel = item.type === "ALL" ? "ALL" : item.type === "AGENT" ? "AI" : "TEAM";
        return `
          <button type="button" class="mention-item ${activeCls}" data-mention-idx="${idx}" role="option" aria-selected="${idx === mentionIndex}">
            <span class="mention-kind mono ${kindCls}">${kindLabel}</span>
            <span class="mention-name">@${esc(item.name)}</span>
            <span class="mention-meta mono">${esc(item.meta)}</span>
          </button>
        `;
      })
      .join("");
    mentionPopup.hidden = false;
  }

  function insertMention(item) {
    if (!item || mentionStart < 0) return;
    const caret = input.selectionStart ?? input.value.length;
    const before = input.value.slice(0, mentionStart);
    const after = input.value.slice(caret);
    const inserted = `@${item.name} `;
    input.value = `${before}${inserted}${after}`;
    const nextPos = before.length + inserted.length;
    input.focus();
    input.setSelectionRange(nextPos, nextPos);
    hideMentionPopup();
  }

  function updateMentionSuggestions() {
    const caret = input.selectionStart ?? input.value.length;
    const before = input.value.slice(0, caret);
    const m = before.match(/(?:^|\s)@([^\s@]{0,32})$/);
    if (!m) {
      hideMentionPopup();
      return;
    }
    const query = m[1].toLowerCase();
    mentionStart = before.lastIndexOf("@");
    const candidates = getCandidates();
    mentionMatches = candidates
      .filter((c) => !query || c.name.toLowerCase().includes(query))
      .slice(0, 8);
    mentionIndex = 0;
    renderMentionPopup();
  }

  input.addEventListener("input", updateMentionSuggestions);
  input.addEventListener("click", updateMentionSuggestions);

  input.addEventListener("keydown", (e) => {
    if (!mentionPopup || mentionPopup.hidden || !mentionMatches.length) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      mentionIndex = (mentionIndex + 1) % mentionMatches.length;
      renderMentionPopup();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      mentionIndex = (mentionIndex - 1 + mentionMatches.length) % mentionMatches.length;
      renderMentionPopup();
    } else if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      insertMention(mentionMatches[mentionIndex]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      hideMentionPopup();
    }
  });

  if (mentionPopup) {
    mentionPopup.addEventListener("mousedown", (e) => {
      const btn = e.target.closest("[data-mention-idx]");
      if (!btn) return;
      e.preventDefault();
      const idx = Number(btn.dataset.mentionIdx);
      insertMention(mentionMatches[idx]);
    });
  }

  document.addEventListener("click", (e) => {
    if (mentionPopup && !mentionPopup.hidden && !e.target.closest(".chat-input-wrap")) {
      hideMentionPopup();
    }
  });

  function render() {
    if (!messages.length) {
      feed.innerHTML = `<div class="finder-empty"><p class="mono">NO MESSAGES YET</p><span>Start a discussion with your team or let connected agents talk here via MCP.</span></div>`;
      return;
    }
    feed.innerHTML = messages
      .map((m) => {
        const isAgent = m.sender_type === "AGENT";
        const senderLabel = isAgent && m.owner_name
          ? `${m.owner_name} → ${m.sender_name}`
          : m.sender_name;
        const timeStr = new Date(m.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        const { html, mentionsMe } = formatBodyWithMentions(m.content);
        return `
          <article class="chat-msg ${isAgent ? "is-agent" : "is-human"} ${mentionsMe ? "is-mention-me" : ""}">
            <div class="chat-msg-head">
              <span class="assignee-pill mono ${isAgent ? "is-agent" : "is-human"}">${isAgent ? "AGENT" : "TEAM"} · ${esc(senderLabel)}</span>
              <span class="mono chat-time">${esc(timeStr)}</span>
            </div>
            <p class="chat-body">${html}</p>
          </article>
        `;
      })
      .join("");
    feed.scrollTop = feed.scrollHeight;
  }

  function connectWS() {
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
    const proto = window.location.protocol === "https:" ? "wss" : "ws";
    const pid = window.PERLICA_PROJECT_ID || 1;
    ws = new WebSocket(`${proto}://${window.location.host}/ws/chat?project_id=${pid}`);
    statusText.textContent = "CONNECTING";

    ws.addEventListener("open", () => {
      statusText.textContent = "LIVE";
    });

    ws.addEventListener("message", (event) => {
      const data = JSON.parse(event.data);
      if (data.type === "init") {
        messages = Array.isArray(data.messages) ? data.messages : [];
        render();
      } else if (data.type === "message" && data.message) {
        if (!messages.some((m) => m.id === data.message.id)) {
          messages.push(data.message);
          render();
        }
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

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const content = input.value.trim();
    if (!content) return;
    input.value = "";
    hideMentionPopup();
    await fetch("/api/chat/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content, project_id: window.PERLICA_PROJECT_ID || 1 }),
    });
  });

  window.addEventListener("perlica:viewchange", (e) => {
    active = e.detail?.view === "chat";
    if (active) {
      connectWS();
      updateNotifyBtn();
    }
  });

  window.addEventListener("perlica:projectchange", () => {
    messages = [];
    if (ws) {
      const old = ws;
      ws = null;
      old.close();
    }
    render();
    if (active) connectWS();
  });

  if (window.location.pathname.startsWith("/chat")) {
    active = true;
    connectWS();
  }
})();
