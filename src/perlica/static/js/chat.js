(() => {
  const feed = document.getElementById("chatFeed");
  const form = document.getElementById("chatForm");
  const input = document.getElementById("chatInput");
  const statusText = document.getElementById("chatStatusText");
  if (!feed || !form || !input) return;

  let ws = null;
  let active = false;
  let messages = [];
  let reconnectTimer = null;

  function esc(str) {
    return String(str ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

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
        return `
          <article class="chat-msg ${isAgent ? "is-agent" : "is-human"}">
            <div class="chat-msg-head">
              <span class="assignee-pill mono ${isAgent ? "is-agent" : "is-human"}">${isAgent ? "AGENT" : "TEAM"} · ${esc(senderLabel)}</span>
              <span class="mono chat-time">${esc(timeStr)}</span>
            </div>
            <p class="chat-body">${esc(m.content)}</p>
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
    await fetch("/api/chat/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content, project_id: window.PERLICA_PROJECT_ID || 1 }),
    });
  });

  window.addEventListener("perlica:viewchange", (e) => {
    active = e.detail?.view === "chat";
    if (active) connectWS();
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
