(() => {
  const bootEl = document.getElementById("bootstrap-data");
  if (!bootEl) return;
  const boot = JSON.parse(bootEl.textContent);

  const COLUMNS = [
    { key: "BACKLOG", label: "Backlog" },
    { key: "IN_PROGRESS", label: "In Progress" },
    { key: "REVIEW", label: "Review" },
    { key: "DONE", label: "Done" },
  ];

  const ROUTE_PATHS = {
    board: "/",
    team: "/team",
    draw: "/draw",
    files: "/files",
    chat: "/chat",
    settings: "/settings",
    database: "/database",
  };

  const PATH_LABELS = {
    board: "// KANBAN BOARD",
    team: "// TEAM & AGENTS",
    draw: "// DRAW BOARD",
    files: "// FILE MANAGER",
    chat: "// CHAT",
    settings: "// PROFILE & THEME",
    database: "// DATABASE",
  };

  const savedProjId = Number(localStorage.getItem("perlica-project-id") || 0);
  const bootProjects = Array.isArray(boot.projects) ? boot.projects : [];
  const initialProject = bootProjects.find((p) => p.id === savedProjId) || bootProjects[0] || null;

  const DEFAULT_AGENTS = ["Perlica Agent", "UI Agent", "Backend Agent", "QA Agent", "Writer Agent"];
  const DEFAULT_TAGS = ["FRONTEND", "BACKEND", "API", "BUG", "UI", "DOCS", "TESTS"];

  const state = {
    view: boot.initialView || "board",
    user: boot.currentUser,
    users: Array.isArray(boot.users) ? boot.users : [],
    teamDirectory: Array.isArray(boot.teamDirectory) ? boot.teamDirectory : [],
    agents: Array.isArray(boot.agents) ? boot.agents : [],
    projects: bootProjects,
    activeProjectId: initialProject ? initialProject.id : boot.activeProjectId,
    agentThemes: Array.isArray(boot.agentThemes) ? boot.agentThemes : [],
    tasks: Array.isArray(boot.tasks) ? boot.tasks : [],
    assigneeFilter: "ALL",
    search: "",
    priorities: boot.priorities || ["LOW", "NORMAL", "HIGH"],
    db: {
      backend: boot.dbBackend,
      target: boot.dbTarget,
      size: boot.dbSize,
    },
    draggingId: null,
  };
  window.PERLICA_PROJECT_ID = state.activeProjectId;

  const $ = (id) => document.getElementById(id);

  function esc(str) {
    return String(str ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function showToast(msg) {
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = msg;
    $("toastStack").appendChild(el);
    window.setTimeout(() => el.remove(), 2800);
  }

  function applyAgentTheme(key) {
    const themeKey = key || "perlica";
    document.documentElement.setAttribute("data-agent", themeKey);
    const meta = state.agentThemes.find((t) => t.key === themeKey);
    const bgImg = $("bgCharacterImg");
    if (meta && meta.image && bgImg && bgImg.getAttribute("src") !== meta.image) {
      bgImg.src = meta.image;
    }
  }

  function getFilteredTasks() {
    const q = state.search.trim().toLowerCase();
    return state.tasks.filter((task) => {
      if (state.assigneeFilter !== "ALL" && task.assignee_type !== state.assigneeFilter) return false;
      if (!q) return true;
      return (
        task.title.toLowerCase().includes(q) ||
        task.code.toLowerCase().includes(q) ||
        task.tag.toLowerCase().includes(q) ||
        task.assignee_name.toLowerCase().includes(q) ||
        (task.description || "").toLowerCase().includes(q)
      );
    });
  }

  function renderBoard() {
    const filtered = getFilteredTasks();
    $("kanbanGrid").innerHTML = COLUMNS.map((col) => {
      const items = filtered.filter((t) => t.column_status === col.key);
      const cardsHtml = items.length
        ? items
            .map((t) => {
              const prioClass = `prio-${t.priority.toLowerCase()}`;
              const assigneeClass = t.assignee_type === "AGENT" ? "is-agent" : "is-human";
              const prefix = t.assignee_type === "AGENT" ? "AI" : "TEAM";
              return `
                <article class="task-card" draggable="true" data-task-id="${t.id}" data-action="edit" tabindex="0">
                  <div class="task-top">
                    <span class="task-code mono">${esc(t.code)}</span>
                    <span class="prio-badge mono ${prioClass}">${esc(t.priority)}</span>
                  </div>
                  <h3 class="task-title">${esc(t.title)}</h3>
                  ${t.description ? `<p class="task-desc">${esc(t.description)}</p>` : ""}
                  <div class="task-footer">
                    <span class="assignee-pill mono ${assigneeClass}">${
                      t.assignee_type === "AGENT" && t.agent_owner_name
                        ? `${esc(t.agent_owner_name)} → ${esc(t.assignee_name)}`
                        : `${prefix} · ${esc(t.assignee_name)}`
                    }</span>
                    <span class="task-tag mono">${esc(t.tag)}</span>
                  </div>
                </article>
              `;
            })
            .join("")
        : `<div class="col-empty">Drop a task here or click +</div>`;

      return `
        <section class="kanban-col" data-col="${col.key}">
          <header class="col-head">
            <div class="col-title-wrap">
              <span class="col-dot" aria-hidden="true"></span>
              <h2 class="col-title">${esc(col.label)}</h2>
              <span class="col-count mono">${items.length}</span>
            </div>
            <button type="button" class="col-add" data-action="add-in-col" data-col="${col.key}" aria-label="Add task to ${esc(col.label)}">+</button>
          </header>
          <div class="col-body" data-dropzone="${col.key}">${cardsHtml}</div>
        </section>
      `;
    }).join("");
  }

  function renderTeam() {
    const byOwner = new Map();
    for (const u of state.teamDirectory) {
      byOwner.set(u.display_name, { name: u.display_name, role: u.role, agents: [], humanTasks: 0, humanDone: 0 });
    }
    for (const ag of state.agents) {
      if (!byOwner.has(ag.owner_name)) {
        byOwner.set(ag.owner_name, { name: ag.owner_name, role: "USER", agents: [], humanTasks: 0, humanDone: 0 });
      }
      byOwner.get(ag.owner_name).agents.push(ag);
    }
    for (const t of state.tasks) {
      if (t.assignee_type === "HUMAN") {
        if (!byOwner.has(t.assignee_name)) {
          byOwner.set(t.assignee_name, { name: t.assignee_name, role: "USER", agents: [], humanTasks: 0, humanDone: 0 });
        }
        const entry = byOwner.get(t.assignee_name);
        entry.humanTasks += 1;
        if (t.column_status === "DONE") entry.humanDone += 1;
      }
    }

    const list = Array.from(byOwner.values());
    $("agentsGrid").innerHTML = list.length
      ? list
          .map((owner) => {
            const agentRows = owner.agents.length
              ? owner.agents
                  .map((ag) => {
                    const agTasks = state.tasks.filter((t) => t.agent_id === ag.id || (t.assignee_type === "AGENT" && t.assignee_name === ag.name)).length;
                    const canRevoke = state.user.role === "ADMIN" || ag.owner_id === state.user.id;
                    return `
                      <div class="sub-agent-row">
                        <div>
                          <strong>${esc(ag.name)}</strong>
                          <span class="mono sub-agent-meta">${esc(ag.provider)} · ${esc(ag.status)} · ${agTasks} tasks</span>
                        </div>
                        ${canRevoke ? `<button type="button" class="action-link is-danger mono" data-revoke-agent="${ag.id}">Revoke</button>` : ""}
                      </div>
                    `;
                  })
                  .join("")
              : `<span class="mono sub-agent-meta">No connected agents yet.</span>`;

            return `
              <article class="agent-card is-human">
                <div class="agent-top">
                  <h3 class="agent-name">${esc(owner.name)}</h3>
                  <span class="assignee-pill mono is-human">${esc(owner.role)}</span>
                </div>
                <div class="agent-stats mono">
                  <div><span>AGENTS</span><strong>${owner.agents.length}</strong></div>
                  <div><span>TASKS</span><strong>${owner.humanTasks}</strong></div>
                  <div><span>DONE</span><strong>${owner.humanDone}</strong></div>
                </div>
                <div class="sub-agents-list">${agentRows}</div>
              </article>
            `;
          })
          .join("")
      : `<div class="col-empty">No users or agents yet.</div>`;
  }

  function renderSettings() {
    $("profileDisplayName").value = state.user.display_name || "";
    $("profileAgentTheme").value = state.user.agent_theme || "perlica";
    $("profileRoleBadge").textContent = state.user.role;
    $("headerUserName").textContent = state.user.display_name;
    $("headerUserRole").textContent = state.user.role;

    const currentTheme = state.user.agent_theme || "perlica";
    $("profileThemePicker").innerHTML = state.agentThemes
      .map(
        (th) => `
          <button type="button" class="theme-swatch ${th.key === currentTheme ? "is-active" : ""}" data-profile-theme="${esc(th.key)}">
            <img src="${esc(th.image)}" alt="" class="swatch-thumb" />
            <span class="swatch-text">
              <strong>${esc(th.name)}</strong>
              <small class="mono"><i class="swatch-mini-dot" style="background: ${esc(th.accent)};"></i>${esc(th.tag)}</small>
            </span>
          </button>
        `
      )
      .join("");

    const isAdmin = state.user.role === "ADMIN";
    $("adminUsersPanel").hidden = !isAdmin;
    $("userHintPanel").hidden = isAdmin;

    if (isAdmin) {
      $("adminUsersList").innerHTML = state.users
        .map((u) => {
          const isSelf = u.id === state.user.id;
          const nextRole = u.role === "ADMIN" ? "USER" : "ADMIN";
          return `
            <div class="user-row">
              <div class="user-row-info">
                <strong>${esc(u.display_name)} <span class="mono" style="color:var(--ink-muted);font-size:11px;">@${esc(u.username)}</span></strong>
                <span class="mono" style="font-size:11px;color:var(--ink-secondary);">${esc(u.role)} · ${esc(u.agent_theme)}</span>
              </div>
              <div class="user-row-actions">
                ${
                  isSelf
                    ? `<span class="role-badge mono">YOU</span>`
                    : `
                      <button type="button" class="btn btn-outline" data-action="toggle-role" data-user-id="${u.id}" data-next-role="${nextRole}">Make ${nextRole}</button>
                      <button type="button" class="btn btn-danger-outline" data-action="delete-user" data-user-id="${u.id}">Delete</button>
                    `
                }
              </div>
            </div>
          `;
        })
        .join("");
    }
  }

  function activeProject() {
    return state.projects.find((p) => p.id === state.activeProjectId) || state.projects[0] || null;
  }

  function renderProjectSwitcher() {
    const sel = $("projectSelect");
    const codeEl = $("activeProjectCode");
    const titleEl = $("heroProjectTitle");
    if (!sel) return;
    sel.innerHTML = state.projects
      .map(
        (p) =>
          `<option value="${p.id}" ${p.id === state.activeProjectId ? "selected" : ""}>${esc(p.name)} (${esc(p.owner_name)})</option>`
      )
      .join("");
    const cur = activeProject();
    if (cur) {
      if (codeEl) codeEl.textContent = cur.code;
      if (titleEl) titleEl.textContent = cur.name;
    }
  }

  async function switchProject(projectId) {
    state.activeProjectId = projectId;
    window.PERLICA_PROJECT_ID = projectId;
    try { localStorage.setItem("perlica-project-id", String(projectId)); } catch {}
    const res = await fetch(`/api/tasks?project_id=${projectId}`);
    if (res.ok) state.tasks = await res.json();
    render();
    window.dispatchEvent(new CustomEvent("perlica:projectchange", { detail: { projectId } }));
  }

  async function createProject() {
    const name = window.prompt("New project name:");
    if (!name || !name.trim()) return;
    const code = window.prompt("Short project code (e.g. APP, AI, WEB):", name.trim().slice(0, 4).toUpperCase()) || "PROJ";
    const res = await fetch("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: name.trim(), code: code.trim() }),
    });
    if (!res.ok) {
      showToast("Could not create project.");
      return;
    }
    const created = await res.json();
    state.projects.push(created);
    showToast(`Created project "${created.name}"`);
    await switchProject(created.id);
  }

  function render() {
    renderProjectSwitcher();
    const total = state.tasks.length;
    const agentCount = state.tasks.filter((t) => t.assignee_type === "AGENT").length;
    const humanCount = total - agentCount;
    const doneCount = state.tasks.filter((t) => t.column_status === "DONE").length;
    const pct = total ? Math.round((doneCount / total) * 100) : 0;

    $("topbarPath").textContent = PATH_LABELS[state.view] || "// KANBAN BOARD";
    $("navTotalCount").textContent = String(total);
    $("statTotal").textContent = String(total);
    $("statAgents").textContent = String(agentCount);
    $("statHumans").textContent = String(humanCount);
    $("statDone").textContent = String(doneCount);
    $("progressFill").style.width = `${pct}%`;
    $("progressLabel").textContent = `${pct}% DONE`;

    const backendUpper = String(state.db.backend || "sqlite").toUpperCase();
    $("heroDbText").textContent = `${backendUpper} · ${state.db.target}`;
    $("dialBackend").textContent = backendUpper;
    $("dialSize").textContent = state.db.size || "-";
    $("dbInfoBackend").textContent = backendUpper;
    $("dbInfoTarget").textContent = state.db.target;
    $("dbInfoSize").textContent = state.db.size || "-";
    $("dbInfoRows").textContent = String(total);

    document.querySelectorAll(".rail-btn[data-route]").forEach((el) => {
      el.classList.toggle("is-active", el.dataset.route === state.view);
    });
    document.querySelectorAll(".view[data-view]").forEach((el) => {
      el.hidden = el.dataset.view !== state.view;
    });
    document.querySelectorAll("[data-assignee-filter]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.assigneeFilter === state.assigneeFilter);
    });

    applyAgentTheme(state.user.agent_theme);
    renderBoard();
    renderTeam();
    renderSettings();
    window.dispatchEvent(new CustomEvent("perlica:viewchange", { detail: { view: state.view } }));
  }

  function navigate(view, push = true) {
    if (!ROUTE_PATHS[view]) view = "board";
    state.view = view;
    if (push && window.location.pathname !== ROUTE_PATHS[view]) {
      window.history.pushState({ view }, "", ROUTE_PATHS[view]);
    }
    render();
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  function viewFromPath(path) {
    if (path.startsWith("/team") || path.startsWith("/agents")) return "team";
    if (path.startsWith("/draw")) return "draw";
    if (path.startsWith("/files")) return "files";
    if (path.startsWith("/chat")) return "chat";
    if (path.startsWith("/settings")) return "settings";
    if (path.startsWith("/database") || path.startsWith("/system")) return "database";
    return "board";
  }

  // Modal helpers
  function renderQuickChips() {
    const type = $("taskAssigneeType").value;
    const currentName = ($("taskAssigneeName").value || "").trim();
    const names =
      type === "HUMAN"
        ? Array.from(
            new Set([
              state.user.display_name,
              ...state.teamDirectory.map((u) => u.display_name),
            ])
          )
        : DEFAULT_AGENTS;

    const datalist = $("assigneeDatalist");
    if (datalist) {
      datalist.innerHTML = names.map((n) => `<option value="${esc(n)}"></option>`).join("");
    }

    const chips = $("assigneeQuickChips");
    if (chips) {
      if (type === "AGENT" && state.agents.length) {
        chips.innerHTML = state.agents
          .map((ag) => {
            const active = ag.name === currentName ? "is-active" : "";
            return `<button type="button" class="quick-chip ${active}" data-pick-assignee="${esc(ag.name)}" data-pick-agent-id="${ag.id}">${esc(ag.name)} (${esc(ag.owner_name)})</button>`;
          })
          .join("");
      } else {
        chips.innerHTML = names
          .map((n) => {
            const isMe = type === "HUMAN" && n === state.user.display_name;
            const active = n === currentName ? "is-active" : "";
            return `<button type="button" class="quick-chip ${active}" data-pick-assignee="${esc(n)}" data-pick-agent-id="">${esc(n)}${isMe ? " (Me)" : ""}</button>`;
          })
          .join("");
      }
    }

    const curTag = ($("taskTag").value || "").trim().toUpperCase();
    const tagChips = $("tagQuickChips");
    if (tagChips) {
      tagChips.innerHTML = DEFAULT_TAGS.map(
        (t) => `<button type="button" class="quick-chip ${t === curTag ? "is-active" : ""}" data-pick-tag="${t}">${t}</button>`
      ).join("");
    }
  }

  function setAssigneeType(type, autoFill = false) {
    $("taskAssigneeType").value = type;
    document.querySelectorAll(".seg-btn[data-assignee-type]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.assigneeType === type);
    });
    if (autoFill) {
      $("taskAssigneeName").value = type === "HUMAN" ? state.user.display_name : DEFAULT_AGENTS[0];
    }
    renderQuickChips();
  }

  function populateModalSelects() {
    $("taskColumn").innerHTML = COLUMNS.map((c) => `<option value="${c.key}">${esc(c.label)}</option>`).join("");
    $("taskPriority").innerHTML = state.priorities.map((p) => `<option value="${p}">${esc(p)}</option>`).join("");
  }

  function openModal({ task = null, column = "BACKLOG" } = {}) {
    const isEdit = Boolean(task);
    const canDelete = isEdit && (state.user.role === "ADMIN" || task.owner_id === state.user.id);
    $("modalKicker").textContent = isEdit ? `// EDIT ${task.code}` : "// NEW TASK";
    $("modalTitle").textContent = isEdit ? "Edit Task" : "Create Task";
    $("saveTaskBtn").textContent = isEdit ? "Save Changes" : "Create Task";
    $("deleteTaskBtn").hidden = !canDelete;

    $("taskId").value = isEdit ? String(task.id) : "";
    $("taskTitle").value = isEdit ? task.title : "";
    $("taskDesc").value = isEdit ? task.description || "" : "";
    $("taskColumn").value = isEdit ? task.column_status : column;
    $("taskPriority").value = isEdit ? task.priority : "NORMAL";
    $("taskTag").value = isEdit ? task.tag : "GENERAL";
    setAssigneeType(isEdit ? task.assignee_type : "HUMAN", false);
    $("taskAssigneeName").value = isEdit ? task.assignee_name : state.user.display_name;
    $("taskAgentId").value = isEdit && task.agent_id ? String(task.agent_id) : "";
    renderQuickChips();

    $("taskModal").hidden = false;
    $("taskTitle").focus();
  }

  function closeModal() {
    $("taskModal").hidden = true;
  }

  // API actions
  async function saveTask(event) {
    event.preventDefault();
    const id = $("taskId").value.trim();
    const rawAgentId = $("taskAgentId").value.trim();
    const payload = {
      title: $("taskTitle").value.trim(),
      description: $("taskDesc").value.trim(),
      column_status: $("taskColumn").value,
      priority: $("taskPriority").value,
      tag: $("taskTag").value.trim() || "GENERAL",
      assignee_type: $("taskAssigneeType").value,
      assignee_name: $("taskAssigneeName").value.trim() || "AI Agent",
      agent_id: $("taskAssigneeType").value === "AGENT" && rawAgentId ? Number(rawAgentId) : null,
      project_id: state.activeProjectId,
    };
    if (!payload.title) return;

    const res = await fetch(id ? `/api/tasks/${id}` : "/api/tasks", {
      method: id ? "PATCH" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      showToast(err.detail || "Could not save task.");
      return;
    }
    const saved = await res.json();
    if (id) {
      const idx = state.tasks.findIndex((t) => t.id === saved.id);
      if (idx >= 0) state.tasks[idx] = saved;
      showToast(`Saved ${saved.code}.`);
    } else {
      state.tasks.unshift(saved);
      showToast(`Added ${saved.code}.`);
    }
    closeModal();
    render();
  }

  async function moveTask(id, targetCol) {
    const task = state.tasks.find((t) => t.id === id);
    if (!task || task.column_status === targetCol) return;
    const prevCol = task.column_status;
    task.column_status = targetCol;
    render();

    const res = await fetch(`/api/tasks/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ column_status: targetCol }),
    });
    if (!res.ok) {
      task.column_status = prevCol;
      render();
      showToast("Could not move task.");
      return;
    }
    const updated = await res.json();
    const idx = state.tasks.findIndex((t) => t.id === updated.id);
    if (idx >= 0) state.tasks[idx] = updated;
    const label = COLUMNS.find((c) => c.key === targetCol)?.label || targetCol;
    showToast(`${updated.code} → ${label}`);
  }

  async function deleteCurrentTask() {
    const id = Number($("taskId").value);
    const task = state.tasks.find((t) => t.id === id);
    if (!task || !window.confirm(`Delete ${task.code} (${task.title})?`)) return;

    const res = await fetch(`/api/tasks/${id}`, { method: "DELETE" });
    if (!res.ok && res.status !== 204) {
      const err = await res.json().catch(() => ({}));
      showToast(err.detail || "Could not delete task.");
      return;
    }
    state.tasks = state.tasks.filter((t) => t.id !== id);
    closeModal();
    render();
    showToast(`Deleted ${task.code}.`);
  }

  async function saveProfile(event) {
    event.preventDefault();
    const payload = {
      display_name: $("profileDisplayName").value.trim(),
      agent_theme: $("profileAgentTheme").value,
    };
    const newPass = $("profileNewPassword").value;
    if (newPass) payload.new_password = newPass;

    const res = await fetch("/api/auth/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      showToast(err.detail || "Could not update profile.");
      return;
    }
    state.user = await res.json();
    $("profileNewPassword").value = "";
    render();
    showToast("Profile & theme saved.");
  }

  async function refreshUsers() {
    const res = await fetch("/api/admin/users");
    if (!res.ok) return;
    state.users = await res.json();
    renderSettings();
    showToast("Users refreshed.");
  }

  async function toggleUserRole(userId, nextRole) {
    const res = await fetch(`/api/admin/users/${userId}/role`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: nextRole }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      showToast(err.detail || "Could not change role.");
      return;
    }
    const updated = await res.json();
    const idx = state.users.findIndex((u) => u.id === updated.id);
    if (idx >= 0) state.users[idx] = updated;
    renderSettings();
    showToast(`${updated.username} is now ${updated.role}.`);
  }

  async function deleteUser(userId) {
    const target = state.users.find((u) => u.id === userId);
    if (!target || !window.confirm(`Delete user @${target.username}?`)) return;
    const res = await fetch(`/api/admin/users/${userId}`, { method: "DELETE" });
    if (!res.ok && res.status !== 204) {
      const err = await res.json().catch(() => ({}));
      showToast(err.detail || "Could not delete user.");
      return;
    }
    state.users = state.users.filter((u) => u.id !== userId);
    renderSettings();
    showToast(`Deleted @${target.username}.`);
  }

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    window.location.href = "/login";
  }

  async function refreshHealth() {
    const res = await fetch("/api/health");
    if (!res.ok) return;
    const data = await res.json();
    state.db.backend = data.database_backend;
    state.db.target = data.database_target;
    state.db.size = data.database_size;
    render();
    showToast("Database info refreshed.");
  }

  function syncThemeLabel() {
    const theme = document.documentElement.getAttribute("data-theme") || "dark";
    const label = theme === "dark" ? "LT" : "DK";
    $("themeIcon").textContent = label;
    if ($("themeToggleMobile")) $("themeToggleMobile").textContent = label;
  }

  function toggleTheme() {
    const cur = document.documentElement.getAttribute("data-theme") || "dark";
    const next = cur === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    try { localStorage.setItem("perlica-theme-v2", next); } catch {}
    syncThemeLabel();
  }

  // Drag & Drop
  document.addEventListener("dragstart", (event) => {
    const card = event.target.closest(".task-card");
    if (!card) return;
    state.draggingId = Number(card.dataset.taskId);
    card.classList.add("is-dragging");
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", String(state.draggingId));
  });

  document.addEventListener("dragend", (event) => {
    const card = event.target.closest(".task-card");
    if (card) card.classList.remove("is-dragging");
    document.querySelectorAll(".kanban-col.is-drag-over").forEach((c) => c.classList.remove("is-drag-over"));
    state.draggingId = null;
  });

  document.addEventListener("dragover", (event) => {
    const col = event.target.closest(".kanban-col");
    if (!col || state.draggingId === null) return;
    event.preventDefault();
    document.querySelectorAll(".kanban-col").forEach((c) => c.classList.toggle("is-drag-over", c === col));
  });

  document.addEventListener("drop", (event) => {
    const col = event.target.closest(".kanban-col");
    if (!col || state.draggingId === null) return;
    event.preventDefault();
    col.classList.remove("is-drag-over");
    const taskId = state.draggingId;
    state.draggingId = null;
    moveTask(taskId, col.dataset.col);
  });

  // Click delegation
  document.addEventListener("click", (event) => {
    const routeEl = event.target.closest("[data-route]");
    if (routeEl) {
      event.preventDefault();
      navigate(routeEl.dataset.route);
      return;
    }
    const filterBtn = event.target.closest("[data-assignee-filter]");
    if (filterBtn) {
      state.assigneeFilter = filterBtn.dataset.assigneeFilter;
      render();
      return;
    }
    const segBtn = event.target.closest("[data-assignee-type]");
    if (segBtn) {
      setAssigneeType(segBtn.dataset.assigneeType, true);
      return;
    }
    const pickAssignee = event.target.closest("[data-pick-assignee]");
    if (pickAssignee) {
      $("taskAssigneeName").value = pickAssignee.dataset.pickAssignee;
      $("taskAgentId").value = pickAssignee.dataset.pickAgentId || "";
      renderQuickChips();
      return;
    }
    const revokeBtn = event.target.closest("[data-revoke-agent]");
    if (revokeBtn) {
      const aid = Number(revokeBtn.dataset.revokeAgent);
      if (!window.confirm("Revoke this agent and disconnect its token?")) return;
      fetch(`/api/agents/${aid}`, { method: "DELETE" }).then((res) => {
        if (res.ok || res.status === 204) {
          state.agents = state.agents.filter((a) => a.id !== aid);
          render();
          showToast("Agent revoked.");
        } else {
          showToast("Could not revoke agent.");
        }
      });
      return;
    }
    const pickTag = event.target.closest("[data-pick-tag]");
    if (pickTag) {
      $("taskTag").value = pickTag.dataset.pickTag;
      renderQuickChips();
      return;
    }
    const profileThemeBtn = event.target.closest("[data-profile-theme]");
    if (profileThemeBtn) {
      const key = profileThemeBtn.dataset.profileTheme;
      $("profileAgentTheme").value = key;
      applyAgentTheme(key);
      document.querySelectorAll("[data-profile-theme]").forEach((b) =>
        b.classList.toggle("is-active", b.dataset.profileTheme === key)
      );
      return;
    }
    const actionEl = event.target.closest("[data-action]");
    if (!actionEl) return;
    const action = actionEl.dataset.action;
    if (action === "new-task") openModal();
    else if (action === "add-in-col") openModal({ column: actionEl.dataset.col });
    else if (action === "edit") {
      const task = state.tasks.find((t) => t.id === Number(actionEl.dataset.taskId));
      if (task) openModal({ task });
    } else if (action === "toggle-role") {
      toggleUserRole(Number(actionEl.dataset.userId), actionEl.dataset.nextRole);
    } else if (action === "delete-user") {
      deleteUser(Number(actionEl.dataset.userId));
    }
  });

  $("searchInput").addEventListener("input", (e) => {
    state.search = e.target.value;
    renderBoard();
  });

  if ($("projectSelect")) {
    $("projectSelect").addEventListener("change", (e) => {
      switchProject(Number(e.target.value));
    });
  }
  if ($("newProjectBtn")) {
    $("newProjectBtn").addEventListener("click", createProject);
  }

  $("openCreateBtn").addEventListener("click", () => openModal());
  $("closeModalBtn").addEventListener("click", closeModal);
  $("cancelModalBtn").addEventListener("click", closeModal);
  $("deleteTaskBtn").addEventListener("click", deleteCurrentTask);
  $("taskForm").addEventListener("submit", saveTask);
  $("profileForm").addEventListener("submit", saveProfile);
  if ($("registerAgentForm")) {
    $("registerAgentForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = $("newAgentName").value.trim();
      const provider = $("newAgentProvider").value;
      if (!name) return;
      const res = await fetch("/api/agents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, provider }),
      });
      if (!res.ok) {
        showToast("Could not register agent.");
        return;
      }
      const created = await res.json();
      state.agents.push(created);
      $("newAgentName").value = "";
      $("agentTokenValue").textContent = created.token;
      const origin = window.location.origin;
      const setupPrompt = `Connect yourself to Perlica as my agent "${created.name}" (${created.provider}):

1. Add this MCP server to your MCP config:
{
  "mcpServers": {
    "perlica": {
      "command": "uv",
      "args": ["--directory", "/home/keqing/git/perlica", "run", "--extra", "mcp", "perlica-mcp"],
      "env": {
        "PERLICA_URL": "${origin}",
        "PERLICA_TOKEN": "${created.token}"
      }
    }
  }
}

2. Once connected, start a recurring check every 15 seconds:
- Call heartbeat(status="WORKING") when starting work and heartbeat(status="IDLE") when done.
- Call list_my_tasks() and work on any task assigned to you in BACKLOG or IN_PROGRESS.
- Move cards to IN_PROGRESS -> REVIEW / DONE using move_task() and update progress with update_task_notes().
- Call read_chat() to see messages from me or other agents, and reply using send_chat().`;
      if ($("agentPromptValue")) $("agentPromptValue").textContent = setupPrompt;
      $("agentCurlHint").textContent = `curl -X POST ${origin}/api/agent/heartbeat -H "Authorization: Bearer ${created.token}" -H "Content-Type: application/json" -d '{"status":"WORKING"}'`;
      $("agentTokenBox").hidden = false;
      render();
      showToast(`Registered ${created.name} under ${state.user.display_name}.`);
    });
  }

  if ($("copyAgentTokenBtn")) {
    $("copyAgentTokenBtn").addEventListener("click", () => {
      navigator.clipboard?.writeText($("agentTokenValue").textContent || "");
      showToast("Token copied.");
    });
  }

  if ($("copyAgentPromptBtn")) {
    $("copyAgentPromptBtn").addEventListener("click", () => {
      navigator.clipboard?.writeText($("agentPromptValue").textContent || "");
      showToast("Setup prompt copied.");
    });
  }

  $("refreshUsersBtn").addEventListener("click", refreshUsers);
  $("refreshDbBtn").addEventListener("click", refreshHealth);
  $("themeToggle").addEventListener("click", toggleTheme);
  if ($("themeToggleMobile")) $("themeToggleMobile").addEventListener("click", toggleTheme);
  $("logoutBtn").addEventListener("click", logout);
  $("logoutBtnSettings").addEventListener("click", logout);

  $("taskModal").addEventListener("click", (e) => {
    if (e.target === $("taskModal")) closeModal();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("taskModal").hidden) closeModal();
    else if (e.key === "/" && state.view === "board" && document.activeElement.tagName !== "INPUT" && document.activeElement.tagName !== "TEXTAREA") {
      e.preventDefault();
      $("searchInput").focus();
    }
  });

  window.addEventListener("popstate", () => navigate(viewFromPath(window.location.pathname), false));

  populateModalSelects();
  syncThemeLabel();
  render();
  if (bootProjects.length && initialProject && initialProject.id !== boot.activeProjectId) {
    switchProject(initialProject.id);
  }

  // Global real-time event sync (updates UI instantly on MCP / backend / peer changes!)
  let eventWs = null;
  let eventRetry = null;
  async function syncTopic(topic) {
    if (topic === "tasks") {
      const pid = state.activeProjectId;
      const res = await fetch(pid ? `/api/tasks?project_id=${pid}` : "/api/tasks");
      if (res.ok) {
        state.tasks = await res.json();
        render();
      }
    } else if (topic === "agents") {
      const res = await fetch("/api/agents");
      if (res.ok) {
        state.agents = await res.json();
        render();
      }
    } else if (topic === "projects") {
      const res = await fetch("/api/projects");
      if (res.ok) {
        state.projects = await res.json();
        renderProjectSwitcher();
      }
    } else if (topic === "files") {
      window.dispatchEvent(new CustomEvent("perlica:files-dirty"));
    }
  }

  function connectEventsWS() {
    if (eventWs && (eventWs.readyState === WebSocket.OPEN || eventWs.readyState === WebSocket.CONNECTING)) return;
    const proto = window.location.protocol === "https:" ? "wss" : "ws";
    eventWs = new WebSocket(`${proto}://${window.location.host}/ws/events`);
    eventWs.addEventListener("message", (e) => {
      try {
        const msg = JSON.parse(e.data);
        if (msg.type === "event" && msg.topic) syncTopic(msg.topic);
      } catch {}
    });
    eventWs.addEventListener("close", () => {
      clearTimeout(eventRetry);
      eventRetry = setTimeout(connectEventsWS, 2000);
    });
  }
  connectEventsWS();
})();
