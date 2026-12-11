(function () {
  "use strict";

  if (window.__lmsBdPinnedPanelLoaded) return;
  window.__lmsBdPinnedPanelLoaded = true;

  let hostEl = null;
  let shadow = null;
  let els = null;
  let cfg = {
    baseUrl: "http://localhost:20128/v1",
    apiKey: "",
    model: "",
    models: [],
    autoEnabled: true,
    autoCors: true,
    pinnedUI: false,
    pinnedCollapsed: false,
    pinnedPos: null,
  };

  function sendBg(msg) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(msg, (resp) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        resolve(resp);
      });
    });
  }

  function ensurePanelMounted() {
    if (hostEl && hostEl.isConnected) return;
    if (!document.body) return;

    hostEl = document.createElement("div");
    hostEl.id = "lms-breakdown-pinned-host";
    Object.assign(hostEl.style, {
      position: "fixed",
      top: cfg.pinnedPos?.top ? `${cfg.pinnedPos.top}px` : "72px",
      right: cfg.pinnedPos?.left !== undefined ? "auto" : "20px",
      left: cfg.pinnedPos?.left !== undefined ? `${cfg.pinnedPos.left}px` : "auto",
      zIndex: "2147483647",
      width: "336px",
      maxWidth: "calc(100vw - 24px)",
    });

    shadow = hostEl.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    style.textContent = `
      *, *::before, *::after { box-sizing: border-box; }
      .card {
        background: #0b1220;
        color: #f1f5f9;
        border: 1px solid #25344f;
        border-radius: 12px;
        box-shadow: 0 16px 40px rgba(0, 0, 0, 0.55);
        font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
        font-size: 12px;
        line-height: 1.4;
        overflow: hidden;
      }
      .hdr {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 9px 11px;
        background: #131c2e;
        border-bottom: 1px solid #25344f;
        cursor: grab;
        user-select: none;
      }
      .hdr:active { cursor: grabbing; }
      .brand {
        display: flex;
        align-items: center;
        gap: 6px;
        font-weight: 700;
        font-size: 13px;
        color: #f1f5f9;
      }
      .brand svg { color: #38bdf8; flex-shrink: 0; }
      .hdr-actions { display: flex; align-items: center; gap: 4px; }
      .hdr-btn {
        min-width: 28px;
        min-height: 28px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        background: transparent;
        color: #94a3b8;
        border: 1px solid transparent;
        border-radius: 6px;
        cursor: pointer;
        padding: 0 6px;
        font-size: 11px;
        font-weight: 600;
      }
      .hdr-btn:hover { background: #1e293b; color: #f1f5f9; border-color: #334155; }
      .hdr-btn.close:hover { background: #7f1d1d; color: #fecaca; border-color: #991b1b; }
      .body { padding: 11px; display: flex; flex-direction: column; gap: 9px; }
      .body.collapsed { display: none; }
      .row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
      }
      .row-label { font-weight: 600; color: #e2e8f0; }
      .switch { position: relative; display: inline-block; width: 40px; height: 22px; flex-shrink: 0; }
      .switch input { opacity: 0; width: 0; height: 0; }
      .slider {
        position: absolute; inset: 0; cursor: pointer;
        background: #26334d; border: 1px solid #334155; border-radius: 999px;
      }
      .slider::before {
        content: ""; position: absolute; width: 16px; height: 16px; left: 2px; top: 2px;
        background: #f8fafc; border-radius: 50%; transition: transform 0.15s ease;
      }
      .switch input:checked + .slider { background: #0284c7; border-color: #0284c7; }
      .switch input:checked + .slider::before { transform: translateX(18px); }
      .field { display: flex; flex-direction: column; gap: 4px; }
      .field-lbl { font-size: 11px; font-weight: 600; color: #94a3b8; }
      .inp, .sel {
        width: 100%; min-height: 34px; padding: 5px 8px;
        background: #131c2e; color: #f1f5f9; border: 1px solid #25344f;
        border-radius: 7px; font-size: 12px; font-family: inherit;
      }
      .inp:focus-visible, .sel:focus-visible, .btn:focus-visible, .hdr-btn:focus-visible {
        outline: 2px solid #38bdf8; outline-offset: 1px;
      }
      .flex-gap { display: flex; gap: 6px; align-items: center; }
      .flex-gap > .inp, .flex-gap > .sel { flex: 1; min-width: 0; }
      .btn {
        min-height: 34px; padding: 0 11px; border-radius: 7px; border: 1px solid #0284c7;
        background: #0284c7; color: #ffffff; font-size: 11px; font-weight: 600;
        cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 5px;
      }
      .btn:hover:not(:disabled) { background: #0369a1; }
      .btn.sec { background: #131c2e; color: #e2e8f0; border-color: #334155; }
      .btn.sec:hover:not(:disabled) { background: #1e293b; }
      .btn:disabled { opacity: 0.6; cursor: not-allowed; }
      .status {
        background: #131c2e; border: 1px solid #25344f; border-radius: 7px;
        padding: 7px 9px; font-size: 11px; color: #cbd5e1; word-break: break-word;
      }
      .status.ok { border-color: #166534; color: #86efac; }
      .status.err { border-color: #991b1b; color: #fca5a5; }
      @media (prefers-reduced-motion: reduce) {
        .slider::before { transition: none; }
      }
    `;

    const card = document.createElement("div");
    card.className = "card";
    card.innerHTML = `
      <div class="hdr" id="hdr">
        <div class="brand">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon></svg>
          <span>LMS Breakdown</span>
        </div>
        <div class="hdr-actions">
          <button type="button" class="hdr-btn" id="btn-collapse" title="Thu gọn / Mở rộng">-</button>
          <button type="button" class="hdr-btn close" id="btn-unpin" title="Bỏ ghim UI">x</button>
        </div>
      </div>
      <div class="body" id="body">
        <div class="row">
          <span class="row-label">Tự động chạy LMS</span>
          <label class="switch">
            <input type="checkbox" id="chk-auto" />
            <span class="slider"></span>
          </label>
        </div>
        <div class="row">
          <span class="row-label">Bật CORS tự động</span>
          <label class="switch">
            <input type="checkbox" id="chk-cors" />
            <span class="slider"></span>
          </label>
        </div>
        <div class="field">
          <label class="field-lbl" for="inp-url">9Router Base URL</label>
          <input class="inp" id="inp-url" type="url" placeholder="http://localhost:20128/v1" spellcheck="false" />
        </div>
        <div class="field">
          <label class="field-lbl" for="inp-key">API Key 9Router</label>
          <div class="flex-gap">
            <input class="inp" id="inp-key" type="password" placeholder="sk-..." spellcheck="false" />
            <button type="button" class="btn sec" id="btn-eye" style="padding:0 9px;">Hiện</button>
          </div>
        </div>
        <div class="field">
          <label class="field-lbl" for="sel-model">Combo / Model</label>
          <div class="flex-gap">
            <select class="sel" id="sel-model"></select>
            <button type="button" class="btn" id="btn-sync">Sync</button>
          </div>
        </div>
        <div class="flex-gap">
          <button type="button" class="btn sec" id="btn-run-now" style="flex:1;">Chạy lại ngay</button>
        </div>
        <div class="status" id="status-box">Sẵn sàng</div>
      </div>
    `;

    shadow.append(style, card);
    document.body.appendChild(hostEl);

    els = {
      hdr: shadow.getElementById("hdr"),
      body: shadow.getElementById("body"),
      btnCollapse: shadow.getElementById("btn-collapse"),
      btnUnpin: shadow.getElementById("btn-unpin"),
      chkAuto: shadow.getElementById("chk-auto"),
      chkCors: shadow.getElementById("chk-cors"),
      inpUrl: shadow.getElementById("inp-url"),
      inpKey: shadow.getElementById("inp-key"),
      btnEye: shadow.getElementById("btn-eye"),
      selModel: shadow.getElementById("sel-model"),
      btnSync: shadow.getElementById("btn-sync"),
      btnRunNow: shadow.getElementById("btn-run-now"),
      statusBox: shadow.getElementById("status-box"),
    };

    wireEvents();
  }

  function wireEvents() {
    els.btnCollapse.addEventListener("click", () => {
      cfg.pinnedCollapsed = !cfg.pinnedCollapsed;
      renderUI();
      sendBg({ type: "LMS_BD_SAVE_CONFIG", patch: { pinnedCollapsed: cfg.pinnedCollapsed } }).catch(() => {});
    });

    els.btnUnpin.addEventListener("click", () => {
      cfg.pinnedUI = false;
      applyVisibility();
      sendBg({ type: "LMS_BD_SAVE_CONFIG", patch: { pinnedUI: false } }).catch(() => {});
    });

    els.chkAuto.addEventListener("change", () => {
      cfg.autoEnabled = els.chkAuto.checked;
      sendBg({ type: "LMS_BD_SAVE_CONFIG", patch: { autoEnabled: cfg.autoEnabled } }).catch(() => {});
    });

    els.chkCors.addEventListener("change", () => {
      cfg.autoCors = els.chkCors.checked;
      sendBg({ type: "LMS_BD_SAVE_CONFIG", patch: { autoCors: cfg.autoCors } }).catch(() => {});
    });

    els.inpUrl.addEventListener("input", () => {
      cfg.baseUrl = els.inpUrl.value.trim();
      sendBg({ type: "LMS_BD_SAVE_CONFIG", patch: { baseUrl: cfg.baseUrl } }).catch(() => {});
    });

    els.inpKey.addEventListener("input", () => {
      cfg.apiKey = els.inpKey.value.trim();
      sendBg({ type: "LMS_BD_SAVE_CONFIG", patch: { apiKey: cfg.apiKey } }).catch(() => {});
    });

    const syncModelsFromPanel = async () => {
      els.btnSync.disabled = true;
      els.btnSync.textContent = "...";
      setStatus("Đang đồng bộ model từ 9Router...");
      try {
        const resp = await sendBg({
          type: "LMS_BD_SYNC_MODELS",
          overrideCfg: { baseUrl: els.inpUrl.value.trim(), apiKey: els.inpKey.value.trim() },
        });
        if (!resp?.ok) throw new Error(resp?.error || "Sync thất bại");
        cfg.models = resp.models;
        cfg.model = resp.selectedModel;
        renderModels();
        setStatus(`Đã đồng bộ ${resp.models.length} model (${resp.selectedModel || "-"}).`, "ok");
      } catch (e) {
        setStatus(`Lỗi Sync: ${e.message}`, "err");
      } finally {
        els.btnSync.disabled = false;
        els.btnSync.textContent = "Sync";
      }
    };

    els.inpKey.addEventListener("change", syncModelsFromPanel);
    els.inpUrl.addEventListener("change", syncModelsFromPanel);

    els.btnEye.addEventListener("click", () => {
      const show = els.inpKey.type === "password";
      els.inpKey.type = show ? "text" : "password";
      els.btnEye.textContent = show ? "Ẩn" : "Hiện";
    });

    els.selModel.addEventListener("change", () => {
      cfg.model = els.selModel.value;
      sendBg({ type: "LMS_BD_SAVE_CONFIG", patch: { model: cfg.model } }).catch(() => {});
      setStatus(`Đã chọn: ${cfg.model}`, "ok");
    });

    els.btnSync.addEventListener("click", syncModelsFromPanel);

    els.btnRunNow.addEventListener("click", () => {
      if (!/rikkei\.edu\.vn/i.test(location.hostname) || !/\/lessons\/[^/]+/.test(location.pathname)) {
        setStatus("Hãy mở trang bài học trên rikkei.edu.vn để chạy.", "err");
        return;
      }
      window.postMessage({ source: "LMS_BD_FORCE_RUN" }, "*");
      setStatus("Đã gửi lệnh chạy lại trên tab hiện tại.", "ok");
    });

    // Drag to reposition
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    els.hdr.addEventListener("mousedown", (e) => {
      if (e.target.closest("button")) return;
      dragging = true;
      const rect = hostEl.getBoundingClientRect();
      startX = e.clientX;
      startY = e.clientY;
      origLeft = rect.left;
      origTop = rect.top;
      e.preventDefault();
    });

    window.addEventListener("mousemove", (e) => {
      if (!dragging || !hostEl) return;
      const left = Math.max(8, Math.min(window.innerWidth - 80, origLeft + (e.clientX - startX)));
      const top = Math.max(8, Math.min(window.innerHeight - 48, origTop + (e.clientY - startY)));
      hostEl.style.left = `${left}px`;
      hostEl.style.top = `${top}px`;
      hostEl.style.right = "auto";
      cfg.pinnedPos = { left, top };
    });

    window.addEventListener("mouseup", () => {
      if (!dragging) return;
      dragging = false;
      if (cfg.pinnedPos) {
        sendBg({ type: "LMS_BD_SAVE_CONFIG", patch: { pinnedPos: cfg.pinnedPos } }).catch(() => {});
      }
    });
  }

  function setStatus(text, cls = "") {
    if (!els) return;
    els.statusBox.textContent = text;
    els.statusBox.className = "status" + (cls ? ` ${cls}` : "");
  }

  function renderModels() {
    if (!els) return;
    const sel = els.selModel;
    while (sel.firstChild) sel.removeChild(sel.firstChild);
    const list = cfg.models || [];
    if (list.length === 0) {
      const opt = document.createElement("option");
      opt.value = cfg.model || "";
      opt.textContent = cfg.model || "Chưa đồng bộ model";
      sel.appendChild(opt);
      return;
    }
    list.forEach((m) => {
      const opt = document.createElement("option");
      opt.value = m.id;
      opt.textContent = m.owned_by === "combo" ? `[combo] ${m.id}` : m.id;
      sel.appendChild(opt);
    });
    if (cfg.model && list.some((m) => m.id === cfg.model)) {
      sel.value = cfg.model;
    }
  }

  function renderUI() {
    if (!els) return;
    els.chkAuto.checked = cfg.autoEnabled !== false;
    els.chkCors.checked = cfg.autoCors !== false;
    if (document.activeElement !== els.inpUrl && shadow.activeElement !== els.inpUrl) {
      els.inpUrl.value = cfg.baseUrl || "http://localhost:20128/v1";
    }
    if (document.activeElement !== els.inpKey && shadow.activeElement !== els.inpKey) {
      els.inpKey.value = cfg.apiKey || "";
    }
    els.body.classList.toggle("collapsed", Boolean(cfg.pinnedCollapsed));
    els.btnCollapse.textContent = cfg.pinnedCollapsed ? "+" : "-";
    renderModels();
  }

  function applyVisibility() {
    if (cfg.pinnedUI) {
      ensurePanelMounted();
      if (hostEl) hostEl.style.display = "block";
      renderUI();
    } else if (hostEl) {
      hostEl.style.display = "none";
    }
  }

  async function init() {
    const resp = await sendBg({ type: "LMS_BD_GET_CONFIG" }).catch(() => null);
    if (resp?.ok && resp.config) {
      cfg = { ...cfg, ...resp.config };
    }
    applyVisibility();

    const stored = await chrome.storage.local.get(["runtimeStatus"]).catch(() => ({}));
    if (stored?.runtimeStatus?.text && els) {
      setStatus(`LMS: ${stored.runtimeStatus.text}`);
    }

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      let shouldApplyUi = false;
      for (const [k, v] of Object.entries(changes)) {
        if (k === "runtimeStatus") {
          if (v.newValue?.text && els) setStatus(`LMS: ${v.newValue.text}`);
        } else {
          cfg[k] = v.newValue;
          shouldApplyUi = true;
        }
      }
      if (shouldApplyUi) applyVisibility();
    });
  }

  init();
})();
