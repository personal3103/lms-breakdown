(function () {
  "use strict";

  const root = (window.__LMS_BD__ = window.__LMS_BD__ || {});
  if (root.__inspectorLoaded) return;
  root.__inspectorLoaded = true;

  let hostEl = null;
  let shadow = null;
  let els = null;
  let isOpen = true;
  let autoEnabled = false;
  let unlockVideoSeek = true;
  let currentSpeed = 1;
  let configReady = false;
  let pos = { left: 14, top: 76 };
  let currentData = {
    stage: "",
    status: "Ready",
    readingText: "",
    items: [],
  };

  function ensureMounted() {
    if (hostEl && hostEl.isConnected) return;
    if (!document.body) return;

    const stale = document.getElementById("lms-breakdown-inspector-host");
    if (stale) stale.remove();

    hostEl = document.createElement("div");
    hostEl.id = "lms-breakdown-inspector-host";
    Object.assign(hostEl.style, {
      position: "fixed",
      left: `${pos.left}px`,
      top: `${pos.top}px`,
      zIndex: "2147483645",
      maxWidth: "calc(100vw - 24px)",
    });

    shadow = hostEl.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    style.textContent = `
      *, *::before, *::after { box-sizing: border-box; }
      .wrap {
        font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
        font-size: 12px;
        line-height: 1.45;
        color: #f1f5f9;
      }
      .fab {
        width: 44px;
        height: 44px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        background: #0b1220;
        color: #38bdf8;
        border: 1px solid #25344f;
        border-radius: 10px;
        box-shadow: 0 10px 26px rgba(0, 0, 0, 0.5);
        cursor: grab;
      }
      .fab:active { cursor: grabbing; }
      .fab:hover { background: #131c2e; border-color: #38bdf8; }
      .fab:focus-visible, .btn-icon:focus-visible, .btn:focus-visible {
        outline: 2px solid #38bdf8;
        outline-offset: 2px;
      }
      .sidebar {
        width: 340px;
        max-width: calc(100vw - 28px);
        max-height: calc(100vh - 100px);
        display: flex;
        flex-direction: column;
        background: #0b1220;
        border: 1px solid #25344f;
        border-radius: 12px;
        box-shadow: 0 16px 40px rgba(0, 0, 0, 0.58);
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
      .hdr-left {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
      }
      .btn-icon {
        width: 30px;
        height: 30px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        background: #0b1220;
        color: #38bdf8;
        border: 1px solid #25344f;
        border-radius: 7px;
        cursor: pointer;
        flex-shrink: 0;
      }
      .btn-icon:hover { background: #1e293b; border-color: #38bdf8; }
      .title {
        font-weight: 700;
        font-size: 13px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .badge {
        font-size: 10px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        padding: 2px 7px;
        border-radius: 999px;
        background: #1e293b;
        color: #38bdf8;
        border: 1px solid #334155;
        flex-shrink: 0;
      }
      .status-line {
        padding: 7px 11px;
        background: #0f172a;
        border-bottom: 1px solid #1e293b;
        font-size: 11px;
        color: #cbd5e1;
      }
      .body {
        padding: 10px;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 8px;
        flex: 1;
        min-height: 120px;
      }
      .reading-box {
        background: #131c2e;
        border: 1px solid #25344f;
        border-radius: 8px;
        padding: 8px;
      }
      .reading-box summary {
        cursor: pointer;
        font-weight: 600;
        font-size: 11px;
        color: #38bdf8;
      }
      .reading-pre {
        margin-top: 6px;
        max-height: 150px;
        overflow-y: auto;
        font-size: 11px;
        color: #cbd5e1;
        white-space: pre-wrap;
        word-break: break-word;
      }
      .item {
        background: #131c2e;
        border: 1px solid #25344f;
        border-radius: 8px;
        padding: 8px 9px;
        display: flex;
        flex-direction: column;
        gap: 5px;
      }
      .item.ok { border-color: #166534; }
      .item.err { border-color: #991b1b; }
      .item-q {
        font-weight: 600;
        color: #f1f5f9;
        font-size: 11.5px;
      }
      .item-a {
        font-size: 11px;
        color: #93c5fd;
        white-space: pre-wrap;
        word-break: break-word;
      }
      .item.ok .item-a { color: #86efac; }
      .item.err .item-a { color: #fca5a5; }
      .item-meta {
        font-size: 10.5px;
        color: #94a3b8;
      }
      .empty {
        text-align: center;
        color: #94a3b8;
        font-size: 11.5px;
        padding: 16px 8px;
      }
      .video-tools {
        background: #131c2e;
        border: 1px solid #25344f;
        border-radius: 8px;
        padding: 7px 8px;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 5px;
      }
      .video-tools-lbl {
        width: 100%;
        font-size: 10.5px;
        font-weight: 600;
        color: #38bdf8;
      }
      .vt-btn {
        min-height: 28px;
        padding: 0 8px;
        border-radius: 6px;
        border: 1px solid #334155;
        background: #0b1220;
        color: #e2e8f0;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
      }
      .vt-btn:hover {
        background: #1e293b;
        border-color: #38bdf8;
        color: #f8fafc;
      }
      .vt-btn:focus-visible {
        outline: 2px solid #38bdf8;
        outline-offset: 1px;
      }
      .vt-btn.active {
        background: #0c4a6e;
        border-color: #38bdf8;
        color: #f8fafc;
      }
      .modal-backdrop {
        position: fixed;
        inset: 0;
        background: rgba(2, 6, 23, 0.72);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 16px;
        z-index: 2147483647;
      }
      .modal {
        width: 480px;
        max-width: 100%;
        max-height: 85vh;
        display: flex;
        flex-direction: column;
        background: #0b1220;
        border: 1px solid #991b1b;
        border-radius: 12px;
        box-shadow: 0 20px 50px rgba(0, 0, 0, 0.7);
        overflow: hidden;
      }
      .modal-hdr {
        padding: 12px 14px;
        background: #1f1218;
        border-bottom: 1px solid #7f1d1d;
        font-weight: 700;
        font-size: 14px;
        color: #fca5a5;
      }
      .modal-body {
        padding: 12px 14px;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 8px;
        font-size: 12px;
        color: #e2e8f0;
      }
      .modal-actions {
        display: flex;
        gap: 8px;
        justify-content: flex-end;
        padding: 10px 14px;
        background: #131c2e;
        border-top: 1px solid #25344f;
      }
      .btn {
        min-height: 36px;
        padding: 0 13px;
        border-radius: 8px;
        border: 1px solid #334155;
        background: #1e293b;
        color: #f1f5f9;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
      }
      .btn:hover { background: #26354d; }
      .btn.primary {
        background: #0284c7;
        border-color: #0284c7;
        color: #ffffff;
      }
      .btn.primary:hover { background: #0369a1; }
      .countdown-box {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 10px;
        padding: 8px 0 4px;
        text-align: center;
      }
      .ring-wrap {
        position: relative;
        width: 84px;
        height: 84px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }
      .ring-svg {
        transform: rotate(-90deg);
      }
      .ring-bg {
        fill: none;
        stroke: #1e293b;
        stroke-width: 6;
      }
      .ring-fg {
        fill: none;
        stroke: #38bdf8;
        stroke-width: 6;
        stroke-linecap: round;
        transition: stroke-dashoffset 0.2s linear;
      }
      .ring-num {
        position: absolute;
        font-size: 24px;
        font-weight: 700;
        color: #f8fafc;
        font-variant-numeric: tabular-nums;
      }
      .countdown-sub {
        font-size: 12px;
        color: #cbd5e1;
      }
      @media (prefers-reduced-motion: reduce) {
        .ring-fg { transition: none; }
      }
    `;

    const hamburgerSvg = `
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <line x1="3" y1="6" x2="21" y2="6"></line>
        <line x1="3" y1="12" x2="21" y2="12"></line>
        <line x1="3" y1="18" x2="21" y2="18"></line>
      </svg>
    `;

    const wrap = document.createElement("div");
    wrap.className = "wrap";
    wrap.innerHTML = `
      <button type="button" class="fab" id="fab" title="Mở bảng theo dõi LMS Breakdown (kéo để di chuyển)" aria-label="Mở bảng theo dõi LMS Breakdown" style="display:none;">
        ${hamburgerSvg}
      </button>
      <aside class="sidebar" id="sidebar" aria-label="Bảng theo dõi tiến trình LMS">
        <div class="hdr" id="hdr">
          <div class="hdr-left">
            <button type="button" class="btn-icon" id="btn-toggle" title="Đóng / Thu gọn bảng" aria-label="Đóng bảng theo dõi">
              ${hamburgerSvg}
            </button>
            <span class="title">LMS Inspector</span>
          </div>
          <span class="badge" id="stage-badge">IDLE</span>
        </div>
        <div class="status-line" id="status-line">Chờ vào trang bài học...</div>
        <div class="body" id="body">
          <div class="empty">Chưa có dữ liệu chặng hiện tại.</div>
        </div>
      </aside>
      <div class="modal-backdrop" id="modal-backdrop" style="display:none;" role="dialog" aria-modal="true">
        <div class="modal">
          <div class="modal-hdr" id="modal-title">Cảnh báo Quiz</div>
          <div class="modal-body" id="modal-body"></div>
          <div class="modal-actions">
            <button type="button" class="btn primary" id="modal-manual">Để tôi tự làm (Tắt tự động)</button>
            <button type="button" class="btn" id="modal-continue">AI thử nốt lượt cuối</button>
          </div>
        </div>
      </div>
      <div class="modal-backdrop" id="cd-backdrop" style="display:none;" role="dialog" aria-modal="true">
        <div class="modal" style="border-color:#25344f; width:380px;">
          <div class="modal-hdr" style="background:#131c2e; border-bottom-color:#25344f; color:#38bdf8;">
            Hoàn thành bài học
          </div>
          <div class="modal-body">
            <div class="countdown-box">
              <div class="ring-wrap">
                <svg class="ring-svg" width="84" height="84" viewBox="0 0 84 84" aria-hidden="true">
                  <circle class="ring-bg" cx="42" cy="42" r="36"></circle>
                  <circle class="ring-fg" id="cd-ring" cx="42" cy="42" r="36"></circle>
                </svg>
                <span class="ring-num" id="cd-num">5</span>
              </div>
              <div class="countdown-sub" id="cd-sub">Nghỉ 5 giây trước khi chuyển sang bài tiếp theo...</div>
            </div>
          </div>
          <div class="modal-actions">
            <button type="button" class="btn" id="cd-pause">Tạm dừng tự động</button>
            <button type="button" class="btn primary" id="cd-now">Chuyển bài ngay</button>
          </div>
        </div>
      </div>
    `;

    shadow.append(style, wrap);
    document.body.appendChild(hostEl);

    els = {
      fab: shadow.getElementById("fab"),
      sidebar: shadow.getElementById("sidebar"),
      hdr: shadow.getElementById("hdr"),
      btnToggle: shadow.getElementById("btn-toggle"),
      stageBadge: shadow.getElementById("stage-badge"),
      statusLine: shadow.getElementById("status-line"),
      body: shadow.getElementById("body"),
      modalBackdrop: shadow.getElementById("modal-backdrop"),
      modalTitle: shadow.getElementById("modal-title"),
      modalBody: shadow.getElementById("modal-body"),
      modalManual: shadow.getElementById("modal-manual"),
      modalContinue: shadow.getElementById("modal-continue"),
      cdBackdrop: shadow.getElementById("cd-backdrop"),
      cdRing: shadow.getElementById("cd-ring"),
      cdNum: shadow.getElementById("cd-num"),
      cdSub: shadow.getElementById("cd-sub"),
      cdPause: shadow.getElementById("cd-pause"),
      cdNow: shadow.getElementById("cd-now"),
    };

    wireInteractions();
    applyOpenState();
  }

  let lastOpenStateKey = "";

  function applyOpenState() {
    if (!els) return;
    const onLesson = Boolean(root.getLessonId && root.getLessonId());
    const modalOpen =
      els.modalBackdrop.style.display !== "none" ||
      els.cdBackdrop.style.display !== "none";
    const isAutoOn = configReady && Boolean(root.state?.configLoaded ? root.state.config.autoEnabled : autoEnabled);
    const shouldShow = onLesson && (isAutoOn || modalOpen);
    const nextKey = `${shouldShow}:${isOpen}`;
    if (nextKey === lastOpenStateKey) return;
    lastOpenStateKey = nextKey;

    if (hostEl) hostEl.style.display = shouldShow ? "block" : "none";
    els.sidebar.style.display = isOpen ? "flex" : "none";
    els.fab.style.display = isOpen ? "none" : "inline-flex";
  }

  function wireInteractions() {
    let dragged = false;

    const makeDraggable = (handleEl, ignoreButtons) => {
      let dragging = false;
      let startX = 0;
      let startY = 0;
      let origLeft = 0;
      let origTop = 0;

      handleEl.addEventListener("mousedown", (e) => {
        if (ignoreButtons && e.target.closest("button")) return;
        dragging = true;
        dragged = false;
        const rect = hostEl.getBoundingClientRect();
        startX = e.clientX;
        startY = e.clientY;
        origLeft = rect.left;
        origTop = rect.top;
        e.preventDefault();
      });

      window.addEventListener("mousemove", (e) => {
        if (!dragging || !hostEl) return;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        if (Math.abs(dx) > 4 || Math.abs(dy) > 4) dragged = true;
        pos.left = Math.max(8, Math.min(window.innerWidth - 60, origLeft + dx));
        pos.top = Math.max(8, Math.min(window.innerHeight - 52, origTop + dy));
        hostEl.style.left = `${pos.left}px`;
        hostEl.style.top = `${pos.top}px`;
      });

      window.addEventListener("mouseup", () => {
        if (!dragging) return;
        dragging = false;
        if (dragged) {
          root.sendBg?.({ type: "LMS_BD_SAVE_CONFIG", patch: { inspectorPos: pos } }).catch(() => {});
        }
      });
    };

    makeDraggable(els.hdr, true);
    makeDraggable(els.fab, false);

    els.btnToggle.addEventListener("click", () => {
      isOpen = false;
      applyOpenState();
      root.sendBg?.({ type: "LMS_BD_SAVE_CONFIG", patch: { inspectorOpen: false } }).catch(() => {});
    });

    els.fab.addEventListener("click", () => {
      if (dragged) {
        dragged = false;
        return;
      }
      isOpen = true;
      applyOpenState();
      root.sendBg?.({ type: "LMS_BD_SAVE_CONFIG", patch: { inspectorOpen: true } }).catch(() => {});
    });
  }

  function renderBody() {
    if (!els) return;
    const stageMap = { video: "VIDEO", read: "BÀI ĐỌC", quiz: "QUIZ" };
    els.stageBadge.textContent = stageMap[currentData.stage] || "IDLE";
    els.statusLine.textContent = currentData.status || "Ready";

    while (els.body.firstChild) els.body.removeChild(els.body.firstChild);

    if (currentData.stage === "video" && unlockVideoSeek) {
      const vt = document.createElement("div");
      vt.className = "video-tools";
      const lbl = document.createElement("div");
      lbl.className = "video-tools-lbl";
      lbl.textContent = "Tua nhanh Video (Đã mở khóa tua)";
      vt.appendChild(lbl);

      const addVtBtn = (text, onClick, isActive = false) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = `vt-btn${isActive ? " active" : ""}`;
        b.textContent = text;
        b.addEventListener("click", onClick);
        vt.appendChild(b);
        return b;
      };

      addVtBtn("-10s", () => root.sendVideoCmd?.("seekDelta", -10));
      addVtBtn("+15s", () => root.sendVideoCmd?.("seekDelta", 15));
      addVtBtn("+60s", () => root.sendVideoCmd?.("seekDelta", 60));
      addVtBtn("Cuối 98%", () => root.sendVideoCmd?.("seekPercent", 0.98));

      const speeds = [1, 1.5, 2, 2.5];
      const speedBtn = addVtBtn(
        `${currentSpeed}x`,
        () => {
          const idx = speeds.indexOf(currentSpeed);
          currentSpeed = speeds[(idx + 1) % speeds.length];
          speedBtn.textContent = `${currentSpeed}x`;
          speedBtn.classList.toggle("active", currentSpeed !== 1);
          root.sendVideoCmd?.("setRate", currentSpeed);
        },
        currentSpeed !== 1,
      );

      els.body.appendChild(vt);
    }

    if (currentData.readingText) {
      const det = document.createElement("details");
      det.className = "reading-box";
      const sum = document.createElement("summary");
      sum.textContent = `Nội dung bài đọc đã trích (${currentData.readingText.length} ký tự)`;
      const pre = document.createElement("div");
      pre.className = "reading-pre";
      pre.textContent = currentData.readingText.slice(0, 6000) + (currentData.readingText.length > 6000 ? "\n...(rút gọn hiển thị)" : "");
      det.append(sum, pre);
      els.body.appendChild(det);
    }

    const items = currentData.items || [];
    if (items.length === 0 && !currentData.readingText) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = "Đang chờ dữ liệu từ chặng hiện tại...";
      els.body.appendChild(empty);
      return;
    }

    items.forEach((it) => {
      const card = document.createElement("div");
      card.className = `item ${it.tone || ""}`;

      const qEl = document.createElement("div");
      qEl.className = "item-q";
      qEl.textContent = it.title || "";
      card.appendChild(qEl);

      if (it.answer) {
        const aEl = document.createElement("div");
        aEl.className = "item-a";
        aEl.textContent = it.answer;
        card.appendChild(aEl);
      }

      if (it.meta) {
        const mEl = document.createElement("div");
        mEl.className = "item-meta";
        mEl.textContent = it.meta;
        card.appendChild(mEl);
      }

      els.body.appendChild(card);
    });
  }

  root.updateInspector = function (patch = {}) {
    currentData = { ...currentData, ...patch };
    const isAutoOn = configReady && Boolean(root.state?.configLoaded ? root.state.config.autoEnabled : autoEnabled);
    if (isAutoOn) {
      ensureMounted();
      applyOpenState();
      renderBody();
    }
  };

  root.syncInspectorVisibility = function () {
    const onLesson = Boolean(root.getLessonId && root.getLessonId());
    const isAutoOn = configReady && Boolean(root.state?.configLoaded ? root.state.config.autoEnabled : autoEnabled);
    if (onLesson && isAutoOn) {
      ensureMounted();
    }
    applyOpenState();
  };

  root.showQuizGuardModal = function ({ title, summary, wrongItems }) {
    ensureMounted();
    return new Promise((resolve) => {
      els.modalTitle.textContent = title || "Quiz đã sai 2 lần - Đã tắt tự động";
      while (els.modalBody.firstChild) els.modalBody.removeChild(els.modalBody.firstChild);

      const intro = document.createElement("div");
      intro.textContent =
        summary ||
        "Hệ thống đã tạm tắt tự động chạy để tránh mất lượt làm bài cuối cùng. Bạn có thể tự chọn đáp án hoặc cho AI thử lại nốt lượt cuối.";
      els.modalBody.appendChild(intro);

      (wrongItems || []).forEach((w) => {
        const card = document.createElement("div");
        card.className = "item err";
        const q = document.createElement("div");
        q.className = "item-q";
        q.textContent = w.question || "";
        const a = document.createElement("div");
        a.className = "item-a";
        a.textContent = w.wrongAnswer || "";
        card.append(q, a);
        if (w.meta) {
          const m = document.createElement("div");
          m.className = "item-meta";
          m.textContent = w.meta;
          card.appendChild(m);
        }
        els.modalBody.appendChild(card);
      });

      els.modalBackdrop.style.display = "flex";
      applyOpenState();

      const cleanup = (choice) => {
        els.modalBackdrop.style.display = "none";
        els.modalManual.onclick = null;
        els.modalContinue.onclick = null;
        applyOpenState();
        resolve(choice);
      };

      els.modalManual.onclick = () => cleanup("manual");
      els.modalContinue.onclick = () => cleanup("continue");
    });
  };

  root.showNextLessonCountdown = function (seconds = 5) {
    ensureMounted();
    return new Promise((resolve) => {
      const totalMs = Math.max(1, seconds) * 1000;
      const circumference = 2 * Math.PI * 36;
      els.cdRing.style.strokeDasharray = `${circumference}`;
      els.cdRing.style.strokeDashoffset = "0";
      els.cdNum.textContent = String(seconds);
      els.cdSub.textContent = `Nghỉ ${seconds} giây để điều chỉnh trước khi qua bài mới...`;
      els.cdBackdrop.style.display = "flex";
      applyOpenState();

      const startedAt = Date.now();
      let done = false;

      const finish = (choice) => {
        if (done) return;
        done = true;
        clearInterval(timer);
        els.cdBackdrop.style.display = "none";
        els.cdPause.onclick = null;
        els.cdNow.onclick = null;
        applyOpenState();
        resolve(choice);
      };

      const timer = setInterval(() => {
        const elapsed = Date.now() - startedAt;
        const leftMs = Math.max(0, totalMs - elapsed);
        const ratio = leftMs / totalMs;
        els.cdRing.style.strokeDashoffset = String(circumference * (1 - ratio));
        els.cdNum.textContent = String(Math.ceil(leftMs / 1000));
        if (leftMs <= 0) {
          finish("proceed");
        }
      }, 100);

      els.cdPause.onclick = () => finish("pause");
      els.cdNow.onclick = () => finish("now");
    });
  };

  // Load saved position, autoEnabled and open state
  root.sendBg?.({ type: "LMS_BD_GET_CONFIG" })
    .then((resp) => {
      if (resp?.ok && resp.config) {
        autoEnabled = resp.config.autoEnabled !== false;
        unlockVideoSeek = resp.config.unlockVideoSeek !== false;
        if (typeof resp.config.inspectorOpen === "boolean") isOpen = resp.config.inspectorOpen;
        if (resp.config.inspectorPos?.left !== undefined) pos = resp.config.inspectorPos;
      }
      configReady = true;
      root.syncInspectorVisibility();
    })
    .catch(() => {});

  if (chrome?.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      if (changes.autoEnabled) {
        autoEnabled = changes.autoEnabled.newValue !== false;
        root.syncInspectorVisibility();
      }
      if (changes.unlockVideoSeek) {
        unlockVideoSeek = changes.unlockVideoSeek.newValue !== false;
        renderBody();
      }
    });
  }
})();
