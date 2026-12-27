(() => {
  const bootEl = document.getElementById("bootstrap-data");
  const mount = document.getElementById("filesListMount");
  if (!bootEl || !mount) return;
  const boot = JSON.parse(bootEl.textContent);
  const currentUser = boot.currentUser || {};

  const dropzone = document.getElementById("fileDropzone");
  const fileInput = document.getElementById("fileInput");
  const browseBtn = document.getElementById("fileBrowseBtn");
  const newFolderBtn = document.getElementById("newFolderBtn");
  const upBtn = document.getElementById("finderUpBtn");
  const crumbsEl = document.getElementById("finderBreadcrumbs");
  const pinnedFoldersEl = document.getElementById("finderPinnedFolders");
  const rootFoldersEl = document.getElementById("finderRootFolders");
  const statusCountEl = document.getElementById("finderStatusCount");
  const searchInput = document.getElementById("fileSearchInput");

  const previewPane = document.getElementById("finderPreview");
  const previewName = document.getElementById("previewName");
  const previewStage = document.getElementById("previewStage");
  const previewMeta = document.getElementById("previewMeta");
  const previewMoveSelect = document.getElementById("previewMoveSelect");
  const previewRenameBtn = document.getElementById("previewRenameBtn");
  const previewOpenBtn = document.getElementById("previewOpenBtn");
  const previewDownloadBtn = document.getElementById("previewDownloadBtn");
  const previewDeleteBtn = document.getElementById("previewDeleteBtn");
  const previewCloseBtn = document.getElementById("previewCloseBtn");

  let folderId = null;
  let category = null;
  let viewMode = "grid";
  let loaded = false;
  let draggedFileId = null;

  let data = {
    folder: null,
    breadcrumbs: [],
    folders: [],
    files: [],
    pinned_folders: [],
    root_folders: [],
    all_folders: [],
  };
  let selectedFile = null;

  function esc(str) {
    return String(str ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function extLabel(file) {
    if (file.is_pdf) return "PDF";
    if (file.is_image) return "IMG";
    const ext = (file.original_name.split(".").pop() || "").toUpperCase();
    return ext && ext !== file.original_name.toUpperCase() ? ext.slice(0, 4) : "FILE";
  }

  function showToast(msg) {
    const stack = document.getElementById("toastStack");
    if (!stack) return;
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = msg;
    stack.appendChild(el);
    window.setTimeout(() => el.remove(), 2600);
  }

  function folderSvg() {
    return `<svg class="finder-folder-svg" viewBox="0 0 48 40" aria-hidden="true">
      <path d="M2 8a3 3 0 0 1 3-3h14l4 4h20a3 3 0 0 1 3 3v22a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3V8Z" fill="var(--accent)"/>
      <path d="M2 14h44v20a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3V14Z" fill="rgba(0,0,0,0.14)"/>
    </svg>`;
  }

  function renderSidebar() {
    document.querySelectorAll("[data-finder-cat]").forEach((btn) => {
      const btnCat = btn.dataset.finderCat || null;
      const active = category === btnCat && (btnCat !== null || folderId === null);
      btn.classList.toggle("is-active", active);
    });

    pinnedFoldersEl.innerHTML = data.pinned_folders.length
      ? data.pinned_folders
          .map(
            (f) =>
              `<button type="button" class="finder-side-btn ${folderId === f.id && !category ? "is-active" : ""}" data-open-folder="${f.id}" data-folder-drop="${f.id}">★ ${esc(f.name)}</button>`
          )
          .join("")
      : `<span class="finder-side-empty mono">Pin any folder ★</span>`;

    rootFoldersEl.innerHTML = data.root_folders.length
      ? data.root_folders
          .map(
            (f) =>
              `<button type="button" class="finder-side-btn ${folderId === f.id && !category ? "is-active" : ""}" data-open-folder="${f.id}" data-folder-drop="${f.id}">▸ ${esc(f.name)}</button>`
          )
          .join("")
      : `<span class="finder-side-empty mono">No folders</span>`;
  }

  function renderBreadcrumbs() {
    const catLabels = { images: "Images", docs: "Docs & PDFs", code: "Code & Notes" };
    if (category) {
      crumbsEl.innerHTML = `<span class="crumb-cur">${esc(catLabels[category] || category)}</span>`;
      upBtn.disabled = true;
      return;
    }
    const parts = [
      `<button type="button" class="crumb-btn" data-open-folder="" data-folder-drop="">Shared Drive</button>`,
      ...data.breadcrumbs.map(
        (c) => `<span class="crumb-sep">/</span><button type="button" class="crumb-btn" data-open-folder="${c.id}" data-folder-drop="${c.id}">${esc(c.name)}</button>`
      ),
    ];
    crumbsEl.innerHTML = parts.join("");
    upBtn.disabled = data.breadcrumbs.length === 0;
  }

  function renderMoveOptions() {
    if (!selectedFile) return;
    const opts = [
      `<option value="" ${selectedFile.folder_id === null ? "selected" : ""}>Shared Drive (root)</option>`,
      ...data.all_folders.map(
        (f) => `<option value="${f.id}" ${selectedFile.folder_id === f.id ? "selected" : ""}>${esc(f.name)}</option>`
      ),
    ];
    previewMoveSelect.innerHTML = opts.join("");
  }

  function renderItems() {
    const q = (searchInput.value || "").trim().toLowerCase();
    const folders = data.folders.filter((f) => !q || f.name.toLowerCase().includes(q));
    const files = data.files.filter(
      (f) => !q || f.original_name.toLowerCase().includes(q) || f.uploader_name.toLowerCase().includes(q)
    );

    const total = folders.length + files.length;
    statusCountEl.textContent = total === 1 ? "1 item" : `${total} items`;

    if (!total) {
      mount.innerHTML = `<div class="finder-empty"><p class="mono">EMPTY FOLDER</p><span>Drop files here or click <strong>+ Folder</strong> / <strong>+ Upload</strong>.</span></div>`;
      return;
    }

    if (viewMode === "grid") {
      const folderCards = folders
        .map((f) => {
          const canDel = currentUser.role === "ADMIN" || f.owner_id === currentUser.id;
          return `
            <div class="finder-tile" data-open-folder="${f.id}" data-folder-drop="${f.id}" tabindex="0" title="Click to open ${esc(f.name)}">
              ${folderSvg()}
              <span class="finder-tile-name">${esc(f.name)}</span>
              <span class="finder-tile-sub mono">${f.is_pinned ? "PINNED" : "FOLDER"}</span>
              <div class="tile-actions">
                <button type="button" class="tile-mini ${f.is_pinned ? "is-pinned" : ""}" data-pin-folder="${f.id}" data-next-pin="${f.is_pinned ? "0" : "1"}" title="${f.is_pinned ? "Unpin favorite" : "Pin to Favorites"}">★</button>
                <button type="button" class="tile-mini" data-rename-folder="${f.id}" data-cur-name="${esc(f.name)}" title="Rename folder">✎</button>
                ${canDel ? `<button type="button" class="tile-mini is-del" data-delete-folder="${f.id}" title="Delete folder">✕</button>` : ""}
              </div>
            </div>
          `;
        })
        .join("");

      const fileCards = files
        .map((f) => {
          const isSel = selectedFile && selectedFile.id === f.id;
          const thumb = f.is_image
            ? `<img src="/api/files/${f.id}/download?preview=1" alt="" class="finder-tile-thumb" loading="lazy" />`
            : `<span class="finder-tile-badge mono ${f.is_pdf ? "is-pdf" : ""}">${esc(extLabel(f))}</span>`;
          return `
            <div class="finder-tile ${isSel ? "is-selected" : ""}" draggable="true" data-drag-file="${f.id}" data-select-file="${f.id}" tabindex="0">
              ${thumb}
              <span class="finder-tile-name">${esc(f.original_name)}</span>
              <span class="finder-tile-sub mono">${formatBytes(f.size_bytes)}</span>
            </div>
          `;
        })
        .join("");

      mount.innerHTML = `<div class="finder-grid">${folderCards}${fileCards}</div>`;
    } else {
      const folderRows = folders
        .map((f) => {
          const canDel = currentUser.role === "ADMIN" || f.owner_id === currentUser.id;
          return `
            <div class="finder-list-row" data-open-folder="${f.id}" data-folder-drop="${f.id}">
              <span class="list-icon-sm">${folderSvg()}</span>
              <span class="list-name">${f.is_pinned ? "★ " : ""}${esc(f.name)}</span>
              <span class="mono list-meta">Folder</span>
              <span class="mono list-meta">${esc(f.owner_name)}</span>
              <span class="list-actions">
                <button type="button" class="action-link mono" data-pin-folder="${f.id}" data-next-pin="${f.is_pinned ? "0" : "1"}">${f.is_pinned ? "Unpin" : "Pin"}</button>
                <button type="button" class="action-link mono" data-rename-folder="${f.id}" data-cur-name="${esc(f.name)}">Rename</button>
                ${canDel ? `<button type="button" class="action-link is-danger mono" data-delete-folder="${f.id}">Del</button>` : ""}
              </span>
            </div>
          `;
        })
        .join("");

      const fileRows = files
        .map((f) => {
          const isSel = selectedFile && selectedFile.id === f.id;
          return `
            <div class="finder-list-row ${isSel ? "is-selected" : ""}" draggable="true" data-drag-file="${f.id}" data-select-file="${f.id}">
              <span class="list-badge mono ${f.is_pdf ? "is-pdf" : ""}">${esc(extLabel(f))}</span>
              <span class="list-name">${esc(f.original_name)}</span>
              <span class="mono list-meta">${formatBytes(f.size_bytes)}</span>
              <span class="mono list-meta">${esc(f.uploader_name)}</span>
              <span class="list-actions">
                <a href="/api/files/${f.id}/download" class="action-link mono" onclick="event.stopPropagation()">Save</a>
              </span>
            </div>
          `;
        })
        .join("");

      mount.innerHTML = `<div class="finder-list">${folderRows}${fileRows}</div>`;
    }
  }

  async function openQuickLook(file) {
    selectedFile = file;
    renderItems();
    renderMoveOptions();
    previewPane.hidden = false;
    previewName.textContent = file.original_name;
    previewOpenBtn.href = `/api/files/${file.id}/download?preview=1`;
    previewDownloadBtn.href = `/api/files/${file.id}/download`;
    previewDeleteBtn.hidden = !(currentUser.role === "ADMIN" || file.uploader_id === currentUser.id);
    previewMeta.innerHTML = `
      <div><span>TYPE</span><strong>${esc(extLabel(file))}</strong></div>
      <div><span>SIZE</span><strong>${formatBytes(file.size_bytes)}</strong></div>
      <div><span>BY</span><strong>${esc(file.uploader_name)}</strong></div>
      <div><span>DATE</span><strong>${new Date(file.created_at).toLocaleDateString()}</strong></div>
    `;

    if (file.is_image) {
      previewStage.innerHTML = `<img src="/api/files/${file.id}/download?preview=1" alt="${esc(file.original_name)}" class="preview-img" />`;
    } else if (file.is_pdf) {
      previewStage.innerHTML = `<iframe src="/api/files/${file.id}/download?preview=1" class="preview-pdf" title="PDF Preview"></iframe>`;
    } else if (file.is_text) {
      previewStage.innerHTML = `<div class="mono" style="padding:16px;color:var(--ink-muted);">Loading preview...</div>`;
      const res = await fetch(`/api/files/${file.id}/text`);
      const text = res.ok ? await res.text() : "Could not load text preview.";
      previewStage.innerHTML = `<pre class="preview-text mono">${esc(text)}</pre>`;
    } else {
      previewStage.innerHTML = `<div class="preview-fallback"><span class="finder-tile-badge mono">${esc(extLabel(file))}</span><p class="mono">No inline preview for this file type.</p></div>`;
    }
  }

  function closeQuickLook() {
    selectedFile = null;
    previewPane.hidden = true;
    renderItems();
  }

  async function loadExplorer() {
    const params = new URLSearchParams();
    if (window.PERLICA_PROJECT_ID) params.set("project_id", String(window.PERLICA_PROJECT_ID));
    if (category) params.set("category", category);
    else if (folderId !== null) params.set("folder_id", String(folderId));
    const res = await fetch(`/api/files/explorer?${params.toString()}`);
    if (!res.ok) {
      showToast("Could not load files.");
      return;
    }
    data = await res.json();
    loaded = true;
    renderSidebar();
    renderBreadcrumbs();
    renderItems();
    renderMoveOptions();
  }

  async function createFolder() {
    const name = window.prompt("New folder name:");
    if (!name || !name.trim()) return;
    const res = await fetch("/api/files/folders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: name.trim(),
        parent_id: category ? null : folderId,
        project_id: window.PERLICA_PROJECT_ID || null,
      }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      showToast(err.detail || "Could not create folder.");
      return;
    }
    showToast(`Created folder "${name.trim()}"`);
    category = null;
    loadExplorer();
  }

  async function pinFolder(id, isPinned) {
    const res = await fetch(`/api/files/folders/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ is_pinned: isPinned }),
    });
    if (!res.ok) {
      showToast("Could not update favorite.");
      return;
    }
    showToast(isPinned ? "Pinned to Favorites ★" : "Unpinned from Favorites");
    loadExplorer();
  }

  async function renameFolder(id, curName) {
    const name = window.prompt("Rename folder:", curName);
    if (!name || !name.trim() || name.trim() === curName) return;
    const res = await fetch(`/api/files/folders/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: name.trim() }),
    });
    if (!res.ok) {
      showToast("Could not rename folder.");
      return;
    }
    showToast(`Renamed to "${name.trim()}"`);
    loadExplorer();
  }

  async function deleteFolder(id) {
    if (!window.confirm("Delete this folder and any subfolders inside?")) return;
    const res = await fetch(`/api/files/folders/${id}`, { method: "DELETE" });
    if (!res.ok && res.status !== 204) {
      const err = await res.json().catch(() => ({}));
      showToast(err.detail || "Could not delete folder.");
      return;
    }
    showToast("Folder deleted.");
    loadExplorer();
  }

  async function moveFileTo(fileId, targetFolderId) {
    const res = await fetch(`/api/files/${fileId}/move`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folder_id: targetFolderId }),
    });
    if (!res.ok) {
      showToast("Could not move file.");
      return;
    }
    showToast("Moved file.");
    if (selectedFile && selectedFile.id === fileId) {
      selectedFile.folder_id = targetFolderId;
    }
    loadExplorer();
  }

  async function renameSelectedFile() {
    if (!selectedFile) return;
    const name = window.prompt("Rename file:", selectedFile.original_name);
    if (!name || !name.trim() || name.trim() === selectedFile.original_name) return;
    const res = await fetch(`/api/files/${selectedFile.id}/rename`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: name.trim() }),
    });
    if (!res.ok) {
      showToast("Could not rename file.");
      return;
    }
    selectedFile = await res.json();
    previewName.textContent = selectedFile.original_name;
    showToast(`Renamed to ${selectedFile.original_name}`);
    loadExplorer();
  }

  async function uploadFiles(fileList) {
    for (const file of fileList) {
      const fd = new FormData();
      fd.append("file", file);
      if (window.PERLICA_PROJECT_ID) fd.append("project_id", String(window.PERLICA_PROJECT_ID));
      if (!category && folderId !== null) fd.append("folder_id", String(folderId));
      const res = await fetch("/api/files", { method: "POST", body: fd });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        showToast(err.detail || `Failed to upload ${file.name}`);
        continue;
      }
      showToast(`Uploaded ${file.name}`);
    }
    loadExplorer();
  }

  async function deleteSelectedFile() {
    if (!selectedFile) return;
    if (!window.confirm(`Delete ${selectedFile.original_name}?`)) return;
    const res = await fetch(`/api/files/${selectedFile.id}`, { method: "DELETE" });
    if (!res.ok && res.status !== 204) {
      const err = await res.json().catch(() => ({}));
      showToast(err.detail || "Could not delete file.");
      return;
    }
    showToast(`Deleted ${selectedFile.original_name}`);
    closeQuickLook();
    loadExplorer();
  }

  // Events
  browseBtn.addEventListener("click", () => fileInput.click());
  newFolderBtn.addEventListener("click", createFolder);
  previewCloseBtn.addEventListener("click", closeQuickLook);
  previewDeleteBtn.addEventListener("click", deleteSelectedFile);
  previewRenameBtn.addEventListener("click", renameSelectedFile);
  previewMoveSelect.addEventListener("change", () => {
    if (!selectedFile) return;
    const val = previewMoveSelect.value;
    moveFileTo(selectedFile.id, val ? Number(val) : null);
  });
  searchInput.addEventListener("input", renderItems);

  upBtn.addEventListener("click", () => {
    if (data.breadcrumbs.length >= 2) folderId = data.breadcrumbs[data.breadcrumbs.length - 2].id;
    else folderId = null;
    closeQuickLook();
    loadExplorer();
  });

  fileInput.addEventListener("change", () => {
    if (fileInput.files.length) uploadFiles(fileInput.files);
    fileInput.value = "";
  });

  document.querySelectorAll("[data-view-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      viewMode = btn.dataset.viewMode;
      document.querySelectorAll("[data-view-mode]").forEach((b) =>
        b.classList.toggle("is-active", b.dataset.viewMode === viewMode)
      );
      renderItems();
    });
  });

  dropzone.addEventListener("click", (e) => {
    const pinBtn = e.target.closest("[data-pin-folder]");
    if (pinBtn) {
      e.stopPropagation();
      pinFolder(Number(pinBtn.dataset.pinFolder), pinBtn.dataset.nextPin === "1");
      return;
    }
    const renBtn = e.target.closest("[data-rename-folder]");
    if (renBtn) {
      e.stopPropagation();
      renameFolder(Number(renBtn.dataset.renameFolder), renBtn.dataset.curName);
      return;
    }
    const delFolder = e.target.closest("[data-delete-folder]");
    if (delFolder) {
      e.stopPropagation();
      deleteFolder(Number(delFolder.dataset.deleteFolder));
      return;
    }
    const catBtn = e.target.closest("[data-finder-cat]");
    if (catBtn) {
      category = catBtn.dataset.finderCat || null;
      if (!category) folderId = null;
      closeQuickLook();
      loadExplorer();
      return;
    }
    const openFolderEl = e.target.closest("[data-open-folder]");
    if (openFolderEl) {
      const raw = openFolderEl.dataset.openFolder;
      category = null;
      folderId = raw ? Number(raw) : null;
      closeQuickLook();
      loadExplorer();
      return;
    }
    const selectFileEl = e.target.closest("[data-select-file]");
    if (selectFileEl) {
      const file = data.files.find((f) => f.id === Number(selectFileEl.dataset.selectFile));
      if (file) openQuickLook(file);
    }
  });

  // Internal file drag -> drop on folder to move, OR external OS files -> upload
  dropzone.addEventListener("dragstart", (e) => {
    const tile = e.target.closest("[data-drag-file]");
    if (!tile) return;
    draggedFileId = Number(tile.dataset.dragFile);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/x-perlica-file", String(draggedFileId));
  });

  dropzone.addEventListener("dragend", () => {
    draggedFileId = null;
    document.querySelectorAll(".is-drop-target").forEach((el) => el.classList.remove("is-drop-target"));
  });

  dropzone.addEventListener("dragover", (e) => {
    e.preventDefault();
    const targetFolder = e.target.closest("[data-folder-drop]");
    document.querySelectorAll(".is-drop-target").forEach((el) => el.classList.toggle("is-drop-target", el === targetFolder));
    if (!draggedFileId && e.dataTransfer.types.includes("Files")) {
      dropzone.classList.add("is-drag-over");
    }
  });

  dropzone.addEventListener("dragleave", (e) => {
    if (!dropzone.contains(e.relatedTarget)) dropzone.classList.remove("is-drag-over");
  });

  dropzone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropzone.classList.remove("is-drag-over");
    document.querySelectorAll(".is-drop-target").forEach((el) => el.classList.remove("is-drop-target"));

    const targetFolder = e.target.closest("[data-folder-drop]");
    if (draggedFileId !== null && targetFolder) {
      const raw = targetFolder.dataset.folderDrop;
      const fid = draggedFileId;
      draggedFileId = null;
      moveFileTo(fid, raw ? Number(raw) : null);
      return;
    }

    if (e.dataTransfer.files && e.dataTransfer.files.length) {
      uploadFiles(e.dataTransfer.files);
    }
  });

  window.addEventListener("perlica:viewchange", (e) => {
    if (e.detail?.view === "files" && !loaded) loadExplorer();
  });

  window.addEventListener("perlica:files-dirty", () => {
    if (loaded) loadExplorer();
  });

  window.addEventListener("perlica:projectchange", () => {
    folderId = null;
    category = null;
    loaded = false;
    closeQuickLook();
    loadExplorer();
  });

  if (window.location.pathname.startsWith("/files")) {
    loadExplorer();
  }
})();
