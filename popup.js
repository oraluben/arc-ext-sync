const GIST_API = "https://api.github.com/gists";
const GIST_FILENAME = "arc-extensions.json";
const STORE_KEYS = { token: "gh_token", gistId: "gh_gist_id" };

const $ = (s) => document.querySelector(s);
const show = (el, cls) => { el.classList.remove("hidden"); if (cls) { el.className = `status ${cls}`; } };
const hide = (el) => el.classList.add("hidden");

let state = { token: "", gistId: "" };

async function loadSettings() {
  const data = await chrome.storage.local.get([STORE_KEYS.token, STORE_KEYS.gistId]);
  state.token = data[STORE_KEYS.token] || "";
  state.gistId = data[STORE_KEYS.gistId] || "";
  $("#input-token").value = state.token;
  $("#input-gist-id").value = state.gistId;
}

async function saveSettings() {
  state.token = $("#input-token").value.trim();
  state.gistId = $("#input-gist-id").value.trim();
  await chrome.storage.local.set({
    [STORE_KEYS.token]: state.token,
    [STORE_KEYS.gistId]: state.gistId,
  });
  hide($("#settings-panel"));
  setStatus("Settings saved.", "ok");
}

function setStatus(msg, type = "info") {
  const el = $("#status");
  el.textContent = msg;
  show(el, type);
  if (type === "ok") setTimeout(() => hide(el), 3000);
}

function ensureToken() {
  if (!state.token) {
    show($("#settings-panel"));
    setStatus("Set your GitHub token first.", "err");
    return false;
  }
  return true;
}

async function gistRequest(method, path = "", body = null) {
  const url = path ? `${GIST_API}/${path}` : GIST_API;
  const opts = {
    method,
    headers: {
      Authorization: `Bearer ${state.token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  };
  if (body) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(url, opts);
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`GitHub API ${res.status}: ${text.slice(0, 200)}`);
  }
  return res.json();
}

async function getLocalExtensions() {
  const all = await chrome.management.getAll();
  return all
    .filter((e) => e.type === "extension" && !e.isApp)
    .filter((e) => e.id !== chrome.runtime.id)
    .map((e) => ({
      id: e.id,
      name: e.name,
      version: e.version,
      enabled: e.enabled,
      icon: e.icons?.length ? e.icons[e.icons.length - 1].url : "",
      storeUrl: e.updateUrl?.includes("google") ? `https://chromewebstore.google.com/detail/${e.id}` : "",
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function renderExtList(container, exts, opts = {}) {
  container.innerHTML = "";
  for (const e of exts) {
    const item = document.createElement("div");
    item.className = `ext-item${e.enabled === false ? " ext-disabled" : ""}`;

    const icon = e.icon
      ? `<img class="ext-icon" src="${e.icon}" alt="">`
      : `<div class="ext-icon" style="background:#444;"></div>`;

    let action = "";
    if (opts.showInstall && e.storeUrl) {
      action = `<a class="ext-action" href="${e.storeUrl}" target="_blank">Install</a>`;
    }

    let badge = "";
    if (opts.badge) {
      badge = `<span class="ext-badge ${opts.badge}">${opts.badge}</span>`;
    }

    item.innerHTML = `
      ${icon}
      <span class="ext-name" title="${e.name}">${e.name}</span>
      <span class="ext-version">v${e.version || "?"}</span>
      ${badge}
      ${action}
    `;
    container.appendChild(item);
  }
}

async function forcePush(exts) {
  const payload = {
    description: "Extension Sync - browser extensions list",
    public: false,
    files: { [GIST_FILENAME]: { content: JSON.stringify(exts, null, 2) } },
  };

  if (state.gistId) {
    await gistRequest("PATCH", state.gistId, payload);
    setStatus(`Updated gist (${exts.length} extensions).`, "ok");
  } else {
    const gist = await gistRequest("POST", "", payload);
    state.gistId = gist.id;
    await chrome.storage.local.set({ [STORE_KEYS.gistId]: gist.id });
    $("#input-gist-id").value = gist.id;
    setStatus(`Created gist (${exts.length} extensions). ID saved.`, "ok");
  }
}

async function pushToGist() {
  if (!ensureToken()) return;
  const btn = $("#btn-push");
  btn.disabled = true;
  try {
    const exts = await getLocalExtensions();

    if (state.gistId) {
      const gist = await gistRequest("GET", state.gistId);
      const file = gist.files[GIST_FILENAME];
      if (file) {
        const remoteExts = JSON.parse(file.content);
        const localIds = new Set(exts.map((e) => e.id));
        const willRemove = remoteExts.filter((e) => !localIds.has(e.id));

        if (willRemove.length > 0) {
          renderExtList($("#confirm-list"), willRemove, { badge: "missing" });
          show($("#confirm-panel"));
          state.pendingPush = exts;
          btn.disabled = false;
          return;
        }
      }
    }

    await forcePush(exts);
  } catch (err) {
    setStatus(`Push failed: ${err.message}`, "err");
  } finally {
    btn.disabled = false;
  }
}

async function pullFromGist() {
  if (!ensureToken()) return;
  if (!state.gistId) {
    setStatus("No Gist ID configured. Push first or enter one in settings.", "err");
    return;
  }
  const btn = $("#btn-pull");
  btn.disabled = true;
  try {
    const gist = await gistRequest("GET", state.gistId);
    const file = gist.files[GIST_FILENAME];
    if (!file) throw new Error(`File "${GIST_FILENAME}" not found in gist.`);

    const remoteExts = JSON.parse(file.content);
    const localExts = await getLocalExtensions();
    const localIds = new Set(localExts.map((e) => e.id));
    const remoteIds = new Set(remoteExts.map((e) => e.id));

    const missing = remoteExts.filter((e) => !localIds.has(e.id));
    const extra = localExts.filter((e) => !remoteIds.has(e.id));

    if (missing.length > 0) {
      $("#missing-count").textContent = `(${missing.length})`;
      renderExtList($("#missing-list"), missing, { showInstall: true, badge: "missing" });
      show($("#missing-panel"));
    } else {
      hide($("#missing-panel"));
    }

    if (extra.length > 0) {
      $("#extra-count").textContent = `(${extra.length})`;
      renderExtList($("#extra-list"), extra, { badge: "extra" });
      show($("#extra-panel"));
    } else {
      hide($("#extra-panel"));
    }

    const synced = localExts.filter((e) => remoteIds.has(e.id)).length;
    setStatus(`Synced: ${synced} | Missing: ${missing.length} | Extra: ${extra.length}`, "info");
  } catch (err) {
    setStatus(`Pull failed: ${err.message}`, "err");
  } finally {
    btn.disabled = false;
  }
}

async function renderLocalList() {
  const exts = await getLocalExtensions();
  $("#local-count").textContent = `(${exts.length})`;
  renderExtList($("#local-list"), exts);
}

document.addEventListener("DOMContentLoaded", async () => {
  await loadSettings();
  await renderLocalList();

  $("#btn-settings").addEventListener("click", () => {
    $("#settings-panel").classList.toggle("hidden");
  });
  $("#btn-save-settings").addEventListener("click", saveSettings);
  $("#btn-push").addEventListener("click", pushToGist);
  $("#btn-pull").addEventListener("click", pullFromGist);

  $("#btn-confirm-push").addEventListener("click", async () => {
    hide($("#confirm-panel"));
    if (!state.pendingPush) return;
    const btn = $("#btn-push");
    btn.disabled = true;
    try {
      await forcePush(state.pendingPush);
    } catch (err) {
      setStatus(`Push failed: ${err.message}`, "err");
    } finally {
      state.pendingPush = null;
      btn.disabled = false;
    }
  });

  $("#btn-cancel-push").addEventListener("click", () => {
    hide($("#confirm-panel"));
    state.pendingPush = null;
    setStatus("Push cancelled.", "info");
  });

  if (!state.token) show($("#settings-panel"));
});
