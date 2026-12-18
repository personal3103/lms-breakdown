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
    unlockVideoSeek: true,
    debugLogEnabled: true,
    pinnedUI: false,
    pinnedCollapsed: false,
    pinnedPos: null,
  };

  function formatRuntimeError(rawMsg) {
    const text = String(rawMsg || "");
    if (/context invalidated/i.test(text)) {
      return "Extension vừa Reload — hãy bấm F5 tải lại trang LMS rồi thử lại.";
    }
    return text || "Lỗi kết nối Extension";
  }

  function sendBg(msg) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(msg, (resp) => {
          if (chrome.runtime.lastError) {
            reject(new Error(formatRuntimeError(chrome.runtime.lastError.message)));
            return;
          }
          resolve(resp);
        });
      } catch (e) {
        reject(new Error(formatRuntimeError(e?.message || e)));
      }
    });
  }

  async function refreshStats() {
    const resp = await sendBg({ type: "LMS_BD_ANSWERS_STATS" }).catch(() => null);
    if (resp?.ok && els?.statsLine) {
      els.statsLine.textContent = `Bin: ${resp.binCount} bài · Đáp án: ${resp.answerLessons} bài (${resp.answerQuestions} câu)`;
    }
  }

  function ensurePanelMounted() {
    if (hostEl && hostEl.isConnected) return;
    if (!document.body) return;

    const stale = document.getElementById("lms-breakdown-pinned-host");
    if (stale) stale.remove();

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
      .brand img { flex-shrink: 0; }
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
      .body { padding: 11px; display: flex; flex-direction: column; gap: 8px; max-height: min(70vh, 600px); overflow: auto; }
      .body.collapsed { display: none; }
      .control-group { flex: none; border: 1px solid #25344f; border-radius: 8px; background: #101929; }
      .control-group > summary { padding: 8px 10px; font-weight: 600; cursor: pointer; border-radius: inherit; }
      .control-group > summary:hover { background: #1a263d; }
      .control-group > summary:focus-visible, .switch:focus-within .slider { outline: 2px solid #38bdf8; outline-offset: 2px; }
      .group-content { display: flex; flex-direction: column; gap: 8px; padding: 0 9px 9px; }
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
      .btn.danger { background: #131c2e; color: #fca5a5; border-color: #7f1d1d; }
      .btn.danger:hover:not(:disabled) { background: #3b1219; border-color: #ef4444; }
      .btn:disabled { opacity: 0.6; cursor: not-allowed; }
      .stats-line { font-size: 10.5px; color: #94a3b8; text-align: center; }
      .modal-backdrop[hidden] { display: none; }
      .modal-backdrop {
        position: fixed; inset: 0; background: rgba(2, 6, 23, 0.78);
        display: flex; align-items: center; justify-content: center; padding: 14px; z-index: 2147483647;
      }
      .modal-card {
        width: 360px; max-width: 100%; max-height: 82vh; background: #0b1220;
        border: 1px solid #25344f; border-radius: 10px; display: flex; flex-direction: column; overflow: hidden;
      }
      .modal-head {
        display: flex; align-items: center; justify-content: space-between;
        padding: 9px 11px; background: #131c2e; border-bottom: 1px solid #25344f; font-weight: 700;
      }
      .modal-select-all {
        display: flex; align-items: center; gap: 8px; padding: 8px 11px;
        border-bottom: 1px solid #1e293b; font-size: 11.5px; font-weight: 600; color: #38bdf8; cursor: pointer;
      }
      .modal-list {
        padding: 8px 11px; overflow-y: auto; max-height: 240px; display: flex; flex-direction: column; gap: 6px;
      }
      .bin-item {
        display: flex; align-items: flex-start; gap: 8px; padding: 6px 8px;
        background: #131c2e; border: 1px solid #25344f; border-radius: 7px; cursor: pointer;
      }
      .bin-item-title { font-size: 11.5px; font-weight: 600; color: #f1f5f9; }
      .bin-item-sub { font-size: 10px; color: #94a3b8; }
      .modal-foot {
        display: flex; gap: 8px; padding: 9px 11px; background: #131c2e; border-top: 1px solid #25344f;
      }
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
          <img src="${chrome.runtime.getURL("assets/icons/icon32.png")}" width="20" height="20" alt="" />
          <span>LMS Breakdown</span>
        </div>
        <div class="hdr-actions">
          <button type="button" class="hdr-btn" id="btn-collapse" title="Thu gọn / Mở rộng">-</button>
          <button type="button" class="hdr-btn close" id="btn-unpin" title="Bỏ ghim UI">x</button>
        </div>
      </div>
      <div class="body" id="body">
        <div class="row">
          <label class="row-label" for="chk-auto">Tự động chạy LMS</label>
          <label class="switch">
            <input type="checkbox" id="chk-auto" />
            <span class="slider"></span>
          </label>
        </div>
        <details class="control-group">
          <summary>Thiết lập 9Router</summary>
          <div class="group-content">
            <div class="row">
              <label class="row-label" for="chk-cors">Bật CORS tự động</label>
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
              <label class="field-lbl" for="inp-key">API Key 9Router (tùy chọn)</label>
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
          </div>
        </details>
        <details class="control-group">
          <summary>Kho đáp án</summary>
          <div class="group-content">
            <div class="stats-line" id="stats-line"></div>
            <button type="button" class="btn" id="btn-scan-answers">Quét đáp án</button>
            <div class="flex-gap">
              <button type="button" class="btn sec" id="btn-import-answers" style="flex:1;">Nhập JSON</button>
              <button type="button" class="btn sec" id="btn-export-answers" style="flex:1;">Tải Answers</button>
            </div>
          </div>
        </details>
        <details class="control-group">
          <summary>Công cụ học tập</summary>
          <div class="group-content">
            <div class="row">
              <label class="row-label" for="chk-unlock-seek">Mở khóa tua Video</label>
              <label class="switch"><input type="checkbox" id="chk-unlock-seek" /><span class="slider"></span></label>
            </div>
            <div class="flex-gap">
              <button type="button" class="btn sec" id="btn-run-now" style="flex:1;">Chạy lại ngay</button>
              <button type="button" class="btn sec" id="btn-scan-assignment" style="flex:1;">Quét đề BTVN (.md)</button>
            </div>
          </div>
        </details>
        <details class="control-group">
          <summary>Nhật ký &amp; trợ giúp</summary>
          <div class="group-content">
            <div class="row">
              <label class="row-label" for="chk-debug-log">Ghi log vào Bin</label>
              <label class="switch"><input type="checkbox" id="chk-debug-log" /><span class="slider"></span></label>
            </div>
            <div class="flex-gap">
              <button type="button" class="btn sec" id="btn-export-log" style="flex:1;">Tải Log Bin</button>
              <button type="button" class="btn danger" id="btn-clear-bin" style="flex:1;">Xóa Bin</button>
            </div>
            <button type="button" class="btn sec" id="btn-open-docs">Xem tài liệu</button>
          </div>
        </details>
        <div class="status" id="status-box" role="status">Sẵn sàng</div>
      </div>
    `;

    const binModal = document.createElement("div");
    binModal.className = "modal-backdrop";
    binModal.id = "bin-modal";
    binModal.hidden = true;
    binModal.innerHTML = `
      <div class="modal-card">
        <div class="modal-head">
          <span>Chọn buổi / bài cần xóa khỏi Bin</span>
          <button type="button" class="hdr-btn" id="btn-bin-close">x</button>
        </div>
        <label class="modal-select-all">
          <input type="checkbox" id="chk-bin-all" />
          <span>Chọn tất cả</span>
        </label>
        <div class="modal-list" id="bin-list"></div>
        <div class="modal-foot">
          <button type="button" class="btn sec" id="btn-bin-cancel" style="flex:1;">Đóng</button>
          <button type="button" class="btn danger" id="btn-bin-delete" style="flex:1;">Xóa mục đã chọn</button>
        </div>
      </div>
    `;

    shadow.append(style, card, binModal);
    document.body.appendChild(hostEl);

    els = {
      hdr: shadow.getElementById("hdr"),
      body: shadow.getElementById("body"),
      btnCollapse: shadow.getElementById("btn-collapse"),
      btnUnpin: shadow.getElementById("btn-unpin"),
      chkAuto: shadow.getElementById("chk-auto"),
      chkCors: shadow.getElementById("chk-cors"),
      chkUnlockSeek: shadow.getElementById("chk-unlock-seek"),
      chkDebugLog: shadow.getElementById("chk-debug-log"),
      inpUrl: shadow.getElementById("inp-url"),
      inpKey: shadow.getElementById("inp-key"),
      btnEye: shadow.getElementById("btn-eye"),
      selModel: shadow.getElementById("sel-model"),
      btnSync: shadow.getElementById("btn-sync"),
      btnRunNow: shadow.getElementById("btn-run-now"),
      btnScanAnswers: shadow.getElementById("btn-scan-answers"),
      btnExportLog: shadow.getElementById("btn-export-log"),
      btnClearBin: shadow.getElementById("btn-clear-bin"),
      btnExportAnswers: shadow.getElementById("btn-export-answers"),
      btnOpenDocs: shadow.getElementById("btn-open-docs"),
      btnScanAssignment: shadow.getElementById("btn-scan-assignment"),
      statsLine: shadow.getElementById("stats-line"),
      binModal: shadow.getElementById("bin-modal"),
      binList: shadow.getElementById("bin-list"),
      chkBinAll: shadow.getElementById("chk-bin-all"),
      btnBinClose: shadow.getElementById("btn-bin-close"),
      btnBinCancel: shadow.getElementById("btn-bin-cancel"),
      btnBinDelete: shadow.getElementById("btn-bin-delete"),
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

    els.chkUnlockSeek.addEventListener("change", () => {
      cfg.unlockVideoSeek = els.chkUnlockSeek.checked;
      sendBg({ type: "LMS_BD_SAVE_CONFIG", patch: { unlockVideoSeek: cfg.unlockVideoSeek } }).catch(() => {});
      setStatus(cfg.unlockVideoSeek ? "Đã bật mở khóa tua Video." : "Đã tắt mở khóa tua Video.", cfg.unlockVideoSeek ? "ok" : "");
    });

    els.chkDebugLog.addEventListener("change", () => {
      cfg.debugLogEnabled = els.chkDebugLog.checked;
      sendBg({ type: "LMS_BD_SAVE_CONFIG", patch: { debugLogEnabled: cfg.debugLogEnabled } }).catch(() => {});
      setStatus(cfg.debugLogEnabled ? "Đã bật lưu log vào Bin." : "Đã tắt lưu log vào Bin.", cfg.debugLogEnabled ? "ok" : "");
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

    els.btnExportLog.addEventListener("click", async () => {
      els.btnExportLog.disabled = true;
      setStatus("Đang tải hàng loạt log trong Bin...");
      try {
        const resp = await sendBg({ type: "LMS_BD_LOG_EXPORT_ALL" });
        if (!resp?.ok) throw new Error(resp?.error || "Xuất Bin thất bại");
        if (resp.total === 0) {
          setStatus("Bin đang trống.", "err");
        } else {
          const okCount = resp.exported?.length || 0;
          const failCount = resp.failed?.length || 0;
          setStatus(
            failCount > 0
              ? `Đã tải ${okCount} file từ Bin, lỗi ${failCount}: ${resp.failed[0].error}`
              : `Đã tải ${okCount} file log từ Bin vào Downloads/bin/.`,
            failCount > 0 ? "err" : "ok",
          );
        }
      } catch (e) {
        setStatus(`Lỗi tải Bin: ${e.message}`, "err");
      } finally {
        els.btnExportLog.disabled = false;
        refreshStats();
      }
    });

    const closeModal = () => {
      if (els?.binModal) els.binModal.hidden = true;
    };

    els.btnClearBin.addEventListener("click", async () => {
      const resp = await sendBg({ type: "LMS_BD_LOG_LIST" }).catch((e) => ({ ok: false, error: e.message }));
      if (!resp?.ok) {
        setStatus(`Lỗi đọc Bin: ${resp?.error || "Không rõ"}`, "err");
        return;
      }
      const items = resp.items || [];
      while (els.binList.firstChild) els.binList.removeChild(els.binList.firstChild);
      els.chkBinAll.checked = false;
      if (items.length === 0) {
        const empty = document.createElement("div");
        empty.style.cssText = "text-align:center; padding:16px; color:#94a3b8;";
        empty.textContent = "Bin đang trống.";
        els.binList.appendChild(empty);
        els.btnBinDelete.disabled = true;
      } else {
        els.btnBinDelete.disabled = false;
        items.forEach((it) => {
          const lbl = document.createElement("label");
          lbl.className = "bin-item";
          const chk = document.createElement("input");
          chk.type = "checkbox";
          chk.value = it.lessonId;
          chk.className = "bin-item-chk";
          const box = document.createElement("div");
          const t = document.createElement("div");
          t.className = "bin-item-title";
          t.textContent = [it.sessionLabel, it.lessonName].filter(Boolean).join(" — ") || it.lessonId;
          const s = document.createElement("div");
          s.className = "bin-item-sub";
          s.textContent = `${it.apiCallCount} API · ${it.eventCount} event`;
          box.append(t, s);
          lbl.append(chk, box);
          els.binList.appendChild(lbl);
        });
      }
      els.binModal.hidden = false;
    });

    els.chkBinAll.addEventListener("change", () => {
      els.binList.querySelectorAll(".bin-item-chk").forEach((c) => {
        c.checked = els.chkBinAll.checked;
      });
    });

    els.btnBinClose.addEventListener("click", closeModal);
    els.btnBinCancel.addEventListener("click", closeModal);

    els.btnBinDelete.addEventListener("click", async () => {
      const selectedIds = [...els.binList.querySelectorAll(".bin-item-chk:checked")].map((c) => c.value);
      if (selectedIds.length === 0) {
        setStatus("Chưa chọn buổi/bài nào để xóa.", "err");
        return;
      }
      els.btnBinDelete.disabled = true;
      try {
        const resp = await sendBg({ type: "LMS_BD_LOG_DELETE", lessonIds: selectedIds });
        if (!resp?.ok) throw new Error(resp?.error || "Xóa Bin thất bại");
        closeModal();
        setStatus(`Đã xóa ${resp.deletedCount} bài khỏi Bin (còn ${resp.remainingCount} bài).`, "ok");
        refreshStats();
      } catch (e) {
        setStatus(`Lỗi xóa Bin: ${e.message}`, "err");
      } finally {
        els.btnBinDelete.disabled = false;
      }
    });

    els.btnExportAnswers.addEventListener("click", async () => {
      els.btnExportAnswers.disabled = true;
      try {
        const resp = await sendBg({ type: "LMS_BD_ANSWERS_EXPORT" });
        if (!resp?.ok) throw new Error(resp?.error || "Xuất answers thất bại");
        setStatus(`Bắt đầu tải ${resp.filename} (${resp.totalLessons} bài, ${resp.totalQuestions} câu).`, "ok");
      } catch (e) {
        setStatus(`Lỗi tải Answers: ${e.message}`, "err");
      } finally {
        els.btnExportAnswers.disabled = false;
        refreshStats();
      }
    });

    globalThis.lmsBindAnswerImport(shadow.getElementById("btn-import-answers"), shadow, sendBg, (result) => {
      setStatus(`Đã nhập JSON. Kho có ${result.answerLessons} bài (${result.answerQuestions} câu).`, "ok");
      refreshStats();
    });

    refreshStats();

    let scanning = false;
    els.btnScanAnswers.addEventListener("click", () => {
      if (!/rikkei\.edu\.vn/i.test(location.hostname)) {
        setStatus("Hãy mở trang rikkei.edu.vn để quét đáp án.", "err");
        return;
      }
      if (scanning) {
        window.postMessage({ source: "LMS_BD_STOP_SCAN" }, "*");
        setStatus("Đang dừng quét đáp án...");
        return;
      }
      scanning = true;
      els.btnScanAnswers.textContent = "Dừng quét";
      setStatus("Đang quét đáp án khóa học...");
      window.postMessage({ source: "LMS_BD_START_SCAN", mode: "course" }, "*");
    });

    let scanningAssignment = false;
    els.btnScanAssignment.addEventListener("click", () => {
      if (!/rikkei\.edu\.vn/i.test(location.hostname)) {
        setStatus("Hãy mở trang rikkei.edu.vn để quét đề bài tập.", "err");
        return;
      }
      if (scanningAssignment) {
        window.postMessage({ source: "LMS_BD_STOP_ASSIGNMENT_SCAN" }, "*");
        setStatus("Đang dừng quét đề...");
        return;
      }
      scanningAssignment = true;
      els.btnScanAssignment.textContent = "Dừng quét đề";
      setStatus("Đang quét nội dung đề bài tập...");
      window.postMessage({ source: "LMS_BD_SCAN_ASSIGNMENT" }, "*");
    });

    els.btnOpenDocs.addEventListener("click", () => {
      sendBg({ type: "LMS_BD_OPEN_DOCS" }).catch(() => {});
    });

    window.addEventListener("message", (ev) => {
      if (ev.source !== window || ev.data?.source !== "LMS_BD_SCAN_PROGRESS") return;
      const d = ev.data;
      if (d.status) setStatus(d.status, d.error ? "err" : d.done ? "ok" : "");
      if (d.done) {
        scanning = false;
        els.btnScanAnswers.textContent = "Quét đáp án";
        refreshStats();
      }
    });

    window.addEventListener("message", (ev) => {
      if (ev.source !== window || ev.data?.source !== "LMS_BD_ASSIGNMENT_PROGRESS") return;
      const d = ev.data;
      if (d.status) setStatus(d.status, d.error ? "err" : d.done ? "ok" : "");
      if (d.done) {
        scanningAssignment = false;
        els.btnScanAssignment.textContent = "Quét đề BTVN (.md)";
      }
    });

    window.addEventListener("message", (ev) => {
      if (ev.source !== window || ev.data?.source !== "LMS_BD_EXPORT_LOG_RESULT") return;
      const r = ev.data.result;
      if (r?.ok) {
        const okCount = r.exported?.length || 0;
        setStatus(`Đã tải ${okCount} file từ Bin vào Downloads/bin/.`, "ok");
      } else {
        setStatus(`Lỗi tải Bin: ${r?.error || "Không rõ"}`, "err");
      }
      refreshStats();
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
    els.chkUnlockSeek.checked = cfg.unlockVideoSeek !== false;
    els.chkDebugLog.checked = cfg.debugLogEnabled !== false;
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
        if (k === "lms_bd_answer_bank_v1") {
          if (els) refreshStats();
        } else if (k === "runtimeStatus") {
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
