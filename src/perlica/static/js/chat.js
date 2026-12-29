(() => {
  const feed = document.getElementById("chatFeed");
  const form = document.getElementById("chatForm");
  const input = document.getElementById("chatInput");
  const statusText = document.getElementById("chatStatusText");
  const mentionPopup = document.getElementById("mentionPopup");
  const notifyBtn = document.getElementById("chatNotifyBtn");
  const replyBar = document.getElementById("chatReplyBar");
  const replyLabel = document.getElementById("chatReplyLabel");
  const replyExcerpt = document.getElementById("chatReplyExcerpt");
  const replyCancelBtn = document.getElementById("chatReplyCancelBtn");
  if (!feed || !form || !input) return;

  let ws = null;
  let active = false;
  let messages = [];
  let reconnectTimer = null;

  let mentionMatches = [];
  let mentionIndex = 0;
  let mentionStart = -1;
  let replyingTo = null; // { id, sender_name, content }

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

  function initials(name) {
    const parts = String(name || "?").trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return "?";
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function getThemeImageMap() {
    const themes = Array.isArray(window.PERLICA_AGENT_THEMES) ? window.PERLICA_AGENT_THEMES : [];
    const map = {};
    for (const t of themes) {
      if (t && t.key) map[t.key] = t.avatar || t.image || "/static/img/perlica.png";
    }
    return map;
  }

  function resolveAvatar(msg) {
    const members = Array.isArray(window.PERLICA_TEAM_DIRECTORY) ? window.PERLICA_TEAM_DIRECTORY : [];
    const agents = Array.isArray(window.PERLICA_AGENTS) ? window.PERLICA_AGENTS : [];
    const imgMap = getThemeImageMap();
    const isAgent = msg.sender_type === "AGENT";

    let ownerTheme = null;
    if (isAgent) {
      const ag =
        (msg.agent_id && agents.find((a) => a.id === msg.agent_id)) ||
        agents.find((a) => (a.name || "").toLowerCase() === (msg.sender_name || "").toLowerCase());
      const ownerName = (ag && ag.owner_name) || msg.owner_name || "";
      const owner = members.find((u) => (u.display_name || "").toLowerCase() === ownerName.toLowerCase());
      ownerTheme = owner ? owner.agent_theme : null;
    } else {
      const user = members.find((u) => (u.display_name || "").toLowerCase() === (msg.sender_name || "").toLowerCase());
      ownerTheme = user ? user.agent_theme : null;
    }

    const src = (ownerTheme && imgMap[ownerTheme]) || imgMap.perlica || "/static/img/perlica.png";
    return { src, label: msg.sender_name || (isAgent ? "Agent" : "Team"), isAgent };
  }

  function isMyOwnMessage(msg) {
    const user = window.PERLICA_CURRENT_USER;
    if (!user || msg.sender_type !== "HUMAN") return false;
    return (msg.sender_name || "").trim().toLowerCase() === (user.display_name || "").trim().toLowerCase();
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

  function applyMentions(escapedText) {
    const candidates = getCandidates()
      .map((c) => c.name)
      .sort((a, b) => b.length - a.length);
    const mySet = getMyTargetSet();
    const user = window.PERLICA_CURRENT_USER;
    const ownsAgent =
      Boolean(user) &&
      Array.isArray(window.PERLICA_AGENTS) &&
      window.PERLICA_AGENTS.some((ag) => ag.owner_id === user.id);

    if (!candidates.length) return { html: escapedText, mentionsMe: false };

    const pattern = candidates.map((n) => escapeRegExp(esc(n))).join("|");
    const re = new RegExp(`(?<![\\w-])@(${pattern})(?![\\w-])`, "gi");
    let mentionsMe = false;
    const html = escapedText.replace(re, (_full, matchedName) => {
      const lower = matchedName.toLowerCase();
      const isMe =
        lower === "all" ||
        lower === "all-members" ||
        (lower === "all-agents" && ownsAgent) ||
        mySet.has(lower);
      if (isMe) mentionsMe = true;
      return `<span class="mention-pill ${isMe ? "is-me" : ""}">@${matchedName}</span>`;
    });
    return { html, mentionsMe };
  }

  function renderInlineMarkdown(rawText) {
    // 1. Stash inline code spans safely
    const codeTokens = [];
    let s = String(rawText ?? "").replace(/`([^`\n]+)`/g, (_m, code) => {
      const idx = codeTokens.push(`<code class="chat-code-inline mono">${esc(code)}</code>`) - 1;
      return `\u0000CODE${idx}\u0000`;
    });

    // 2. Escape remaining text
    s = esc(s);

    // 3. Markdown links [label](https://...)
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label, url) => {
      return `<a class="chat-md-link" href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    });

    // 4. Autolink bare URLs (not already inside href="...")
    s = s.replace(/(^|[\s(>])(https?:\/\/[^\s<)]+)/g, (_m, prefix, url) => {
      return `${prefix}<a class="chat-md-link" href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`;
    });

    // 5. Bold, italic, strikethrough
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/~~([^~]+)~~/g, "<del>$1</del>");
    s = s.replace(/(^|[^\*])\*([^*\n]+)\*/g, "$1<em>$2</em>");

    // 6. Highlight @mentions outside code spans
    const mentionRes = applyMentions(s);
    s = mentionRes.html;

    // 7. Restore inline code spans
    s = s.replace(/\u0000CODE(\d+)\u0000/g, (_m, idx) => codeTokens[Number(idx)] || "");
    return { html: s, mentionsMe: mentionRes.mentionsMe };
  }

  function formatBodyWithMentions(content) {
    const raw = String(content ?? "");
    const blockTokens = [];
    // Extract fenced code blocks ```lang\n...\n```
    const withoutBlocks = raw.replace(/```([a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g, (_m, lang, code) => {
      const langLabel = lang ? `<span class="chat-code-lang mono">${esc(lang)}</span>` : "";
      const idx =
        blockTokens.push(
          `<div class="chat-code-block">${langLabel}<pre class="mono"><code>${esc(code.replace(/\n$/, ""))}</code></pre></div>`
        ) - 1;
      return `\u0000BLK${idx}\u0000`;
    });

    let mentionsMe = false;
    const lines = withoutBlocks.split("\n");
    const out = [];
    let inList = false;

    const closeList = () => {
      if (inList) {
        out.push("</ul>");
        inList = false;
      }
    };

    for (const line of lines) {
      const blkM = line.trim().match(/^\u0000BLK(\d+)\u0000$/);
      if (blkM) {
        closeList();
        out.push(blockTokens[Number(blkM[1])] || "");
        continue;
      }
      const listM = line.match(/^\s*[-*]\s+(.*)$/);
      if (listM) {
        if (!inList) {
          out.push('<ul class="chat-md-list">');
          inList = true;
        }
        const res = renderInlineMarkdown(listM[1]);
        if (res.mentionsMe) mentionsMe = true;
        out.push(`<li>${res.html}</li>`);
        continue;
      }
      closeList();
      const quoteM = line.match(/^>\s?(.*)$/);
      if (quoteM) {
        const res = renderInlineMarkdown(quoteM[1]);
        if (res.mentionsMe) mentionsMe = true;
        out.push(`<blockquote class="chat-md-quote">${res.html}</blockquote>`);
        continue;
      }
      if (!line.trim()) {
        out.push('<div class="chat-md-spacer"></div>');
        continue;
      }
      const res = renderInlineMarkdown(line);
      if (res.mentionsMe) mentionsMe = true;
      out.push(`<div>${res.html}</div>`);
    }
    closeList();

    let html = out.join("");
    html = html.replace(/\u0000BLK(\d+)\u0000/g, (_m, idx) => blockTokens[Number(idx)] || "");
    return { html, mentionsMe };
  }

  function setReplyTarget(msg) {
    replyingTo = msg || null;
    if (!replyBar) return;
    if (!replyingTo) {
      replyBar.hidden = true;
      return;
    }
    const cleanExcerpt = String(replyingTo.content || "").slice(0, 120);
    if (replyLabel) replyLabel.textContent = `REPLYING TO ${replyingTo.sender_name}`;
    if (replyExcerpt) replyExcerpt.textContent = cleanExcerpt;
    replyBar.hidden = false;
    input.focus();
  }

  if (replyCancelBtn) {
    replyCancelBtn.addEventListener("click", () => setReplyTarget(null));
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
    if (mentionPopup && !mentionPopup.hidden && mentionMatches.length) {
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
      return;
    }
    if (e.key === "Escape" && replyingTo) {
      setReplyTarget(null);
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

  feed.addEventListener("click", (e) => {
    const replyBtn = e.target.closest("[data-reply-msg]");
    if (replyBtn) {
      const id = Number(replyBtn.dataset.replyMsg);
      const target = messages.find((m) => m.id === id);
      if (target) setReplyTarget(target);
      return;
    }
    const jumpEl = e.target.closest("[data-jump-msg]");
    if (jumpEl) {
      const targetId = Number(jumpEl.dataset.jumpMsg);
      const el = feed.querySelector(`[data-msg-id="${targetId}"]`);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        el.classList.remove("is-flash");
        void el.offsetWidth;
        el.classList.add("is-flash");
      }
    }
  });

  function render() {
    if (!messages.length) {
      feed.innerHTML = `<div class="finder-empty"><p class="mono">NO MESSAGES YET</p><span>Start a discussion with your team or let connected agents talk here via MCP.</span></div>`;
      return;
    }
    const byId = new Map(messages.map((m) => [m.id, m]));
    feed.innerHTML = messages
      .map((m) => {
        const isAgent = m.sender_type === "AGENT";
        const isSelf = isMyOwnMessage(m);
        const senderLabel = isAgent && m.owner_name
          ? `${m.owner_name} → ${m.sender_name}`
          : m.sender_name;
        const timeStr = new Date(m.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        const { html, mentionsMe } = formatBodyWithMentions(m.content);
        const avatar = resolveAvatar(m);

        let replyQuoteHtml = "";
        if (m.reply_to_id) {
          const parent = byId.get(m.reply_to_id);
          const rSender = m.reply_to_sender || (parent ? parent.sender_name : "Message");
          const rExcerpt =
            m.reply_to_excerpt || (parent ? String(parent.content || "").slice(0, 140) : "Original message");
          replyQuoteHtml = `
            <button type="button" class="chat-reply-quote" data-jump-msg="${m.reply_to_id}">
              <span class="mono chat-reply-quote-author">${esc(rSender)}</span>
              <span class="chat-reply-quote-text">${esc(rExcerpt)}</span>
            </button>
          `;
        }

        const avatarHtml = `
          <div class="chat-avatar ${isAgent ? "is-agent" : "is-human"}" title="${esc(senderLabel)}">
            <img src="${esc(avatar.src)}" alt="${esc(avatar.label)}" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='grid'" />
            <span class="chat-avatar-fallback mono" style="display:none">${esc(initials(avatar.label))}</span>
            ${isAgent ? `<span class="chat-avatar-badge mono">AI</span>` : ""}
          </div>
        `;

        return `
          <div class="chat-row ${isSelf ? "is-self" : "is-other"}" data-msg-id="${m.id}">
            ${avatarHtml}
            <article class="chat-msg ${isAgent ? "is-agent" : "is-human"} ${isSelf ? "is-self" : ""} ${mentionsMe && !isSelf ? "is-mention-me" : ""}">
              <div class="chat-msg-head">
                <span class="assignee-pill mono ${isAgent ? "is-agent" : "is-human"}">${isAgent ? "AGENT" : "TEAM"} · ${esc(senderLabel)}</span>
                <div class="chat-msg-actions">
                  <button type="button" class="chat-reply-btn mono" data-reply-msg="${m.id}" title="Reply to message">↩ Reply</button>
                  <span class="mono chat-time">${esc(timeStr)}</span>
                </div>
              </div>
              ${replyQuoteHtml}
              <div class="chat-body chat-md">${html}</div>
            </article>
          </div>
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
    const payload = { content, project_id: window.PERLICA_PROJECT_ID || 1 };
    if (replyingTo) payload.reply_to_id = replyingTo.id;
    input.value = "";
    hideMentionPopup();
    setReplyTarget(null);
    await fetch("/api/chat/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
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
    setReplyTarget(null);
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
