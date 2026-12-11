(function () {
  "use strict";

  const root = (window.__LMS_BD__ = window.__LMS_BD__ || {});
  if (root.__sharedLoaded) return;
  root.__sharedLoaded = true;

  root.state = {
    config: { autoEnabled: false, autoCors: true, pinnedUI: false, apiKey: "", model: "" },
    configLoaded: false,
    isRunning: false,
    pausedByError: false,
    lastStageKey: "",
    lastQuizBridgePayload: null,
    blockedStageKeys: new Set(),
  };

  root.sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  root.norm = (s) => String(s || "").replace(/\s+/g, " ").trim();
  root.stripHtml = (h) => String(h || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();

  root.parseJsonFromAi = function (rawText) {
    let cleaned = String(rawText || "").trim();
    const fence = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) cleaned = fence[1].trim();
    try {
      return JSON.parse(cleaned);
    } catch {}
    const firstObj = cleaned.indexOf("{");
    const lastObj = cleaned.lastIndexOf("}");
    if (firstObj !== -1 && lastObj > firstObj) {
      return JSON.parse(cleaned.slice(firstObj, lastObj + 1));
    }
    const firstArr = cleaned.indexOf("[");
    const lastArr = cleaned.lastIndexOf("]");
    if (firstArr !== -1 && lastArr > firstArr) {
      return JSON.parse(cleaned.slice(firstArr, lastArr + 1));
    }
    throw new Error("Invalid JSON output from AI.");
  };

  root.sendBg = function (msg) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(msg, (resp) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        resolve(resp);
      });
    });
  };

  root.callAi = async function (messages, temperature = 0.2) {
    if (!root.state.config.autoCors) {
      throw new Error("Auto CORS bridge is disabled.");
    }
    const resp = await root.sendBg({ type: "LMS_BD_CHAT", messages, temperature });
    if (!resp?.ok) throw new Error(resp?.error || "9Router request failed.");
    return resp.text;
  };

  root.getLessonId = function () {
    const m = location.pathname.match(/\/lessons\/([^/]+)/);
    return m ? m[1] : "";
  };

  root.findBearerToken = function () {
    const found = [];
    for (const st of [localStorage, sessionStorage]) {
      for (let i = 0; i < st.length; i++) {
        const k = st.key(i) || "";
        const v = st.getItem(k) || "";
        const hit = v.match(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
        if (hit) found.push({ key: k, token: hit[0] });
      }
    }
    const preferred = found.find((x) => /access|auth|token/i.test(x.key));
    return (preferred || found[0])?.token || null;
  };

  root.apiFetch = async function (url, options = {}) {
    const tk = root.findBearerToken();
    const headers = {
      ...(options.headers || {}),
      ...(tk ? { Authorization: `Bearer ${tk}` } : {}),
    };
    return fetch(url, { credentials: "include", ...options, headers });
  };

  // Minimal floating status pill (auto-hidden when pinnedUI is active)
  const pill = document.createElement("div");
  pill.id = "lms-breakdown-status-pill";
  Object.assign(pill.style, {
    position: "fixed",
    bottom: "14px",
    left: "14px",
    zIndex: "2147483646",
    display: "none",
    alignItems: "center",
    gap: "8px",
    background: "rgba(15, 23, 42, 0.95)",
    color: "#F8FAFC",
    border: "1px solid rgba(56, 189, 248, 0.55)",
    borderRadius: "999px",
    padding: "6px 10px 6px 12px",
    fontFamily: "system-ui, -apple-system, sans-serif",
    fontSize: "12px",
    boxShadow: "0 8px 24px rgba(0, 0, 0, 0.45)",
    maxWidth: "420px",
  });

  const pillText = document.createElement("span");
  pillText.textContent = "LMS Breakdown: Ready";
  Object.assign(pillText.style, {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    flex: "1",
  });

  const pillActionBtn = document.createElement("button");
  pillActionBtn.type = "button";
  pillActionBtn.textContent = "Pause";
  Object.assign(pillActionBtn.style, {
    background: "#1E293B",
    color: "#38BDF8",
    border: "1px solid #334155",
    borderRadius: "999px",
    padding: "3px 9px",
    fontSize: "11px",
    fontWeight: "600",
    cursor: "pointer",
    flexShrink: "0",
  });

  pillActionBtn.addEventListener("click", async () => {
    if (root.state.pausedByError) {
      root.state.pausedByError = false;
      root.state.blockedStageKeys.clear();
      root.state.lastStageKey = "";
      root.updatePill("Retrying...", "#38BDF8");
      if (typeof root.tick === "function") root.tick();
      return;
    }
    const next = !root.state.config.autoEnabled;
    root.state.config.autoEnabled = next;
    await root.sendBg({ type: "LMS_BD_SAVE_CONFIG", patch: { autoEnabled: next } }).catch(() => {});
    root.updatePill(next ? "Auto enabled" : "Paused", next ? "#38BDF8" : "#94A3B8");
    if (next) {
      root.state.lastStageKey = "";
      if (typeof root.tick === "function") root.tick();
    }
  });

  pill.append(pillText, pillActionBtn);
  root.pill = pill;

  let lastStatusSent = "";

  root.updatePill = function (text, borderColor = "#38BDF8", stage = "") {
    const statusKey = `${text}|${stage}|${root.getLessonId()}|${Boolean(root.state.config.pinnedUI)}|${Boolean(root.state.config.autoEnabled)}`;
    if (statusKey === lastStatusSent) return;
    lastStatusSent = statusKey;

    if (!pill.isConnected && document.body && !root.__inspectorLoaded) {
      document.body.appendChild(pill);
    }
    if (pill.isConnected) {
      pill.style.display = root.getLessonId() && !root.state.config.pinnedUI && !root.__inspectorLoaded ? "flex" : "none";
      pill.style.borderColor = borderColor;
      pillText.textContent = `LMS Breakdown: ${text}`;
      pillActionBtn.textContent = root.state.pausedByError
        ? "Retry"
        : root.state.config.autoEnabled
          ? "Pause"
          : "Resume";
    }
    if (typeof root.updateInspector === "function") {
      root.updateInspector({
        ...(stage ? { stage } : {}),
        status: text,
      });
    }
    root.sendBg({
      type: "LMS_BD_SET_STATUS",
      status: { text, stage, lessonId: root.getLessonId(), updatedAt: Date.now() },
    }).catch(() => {});
  };

  root.isVisible = function (el) {
    return Boolean(el && !el.hidden && (el.offsetParent !== null || el.getClientRects().length > 0));
  };

  root.findPageButton = function (regex) {
    const btns = document.getElementsByTagName("button");
    for (let i = 0; i < btns.length; i++) {
      const b = btns[i];
      if (b.disabled || pill.contains(b)) continue;
      const txt = root.norm(b.textContent);
      if (regex.test(txt) && root.isVisible(b)) return b;
    }
    return null;
  };

  root.detectActiveStage = function () {
    // Zero-reflow checks first: buttons & iframes/video elements
    if (root.findPageButton(/^Nộp đáp án$|^Làm lại$/i)) {
      return "quiz";
    }
    const readIframe = document.querySelector('iframe[src*="/api/reading-html"]');
    if ((readIframe && root.isVisible(readIframe)) || root.findPageButton(/Nộp bài đọc|Nộp lại để chấm/i)) {
      return "read";
    }
    const vidEl = document.querySelector("video, iframe[src*='youtube.com'], iframe[src*='youtu.be']");
    if (vidEl && root.isVisible(vidEl)) {
      return "video";
    }
    // Lightweight fallback using textContent (does NOT trigger layout reflow like innerText)
    const bodyTxt = document.body?.textContent || "";
    if (/Số lượt còn lại:|Đã trả lời \d+\/\d+/i.test(bodyTxt)) return "quiz";
    if (/Câu hỏi kiểm tra bài đọc|Mục lục bài đọc/i.test(bodyTxt)) return "read";
    if (root.findPageButton(/^Video$/i)) return "video";
    return "";
  };

  root.confirmNextLessonDelay = async function () {
    if (typeof root.showNextLessonCountdown !== "function") {
      await root.sleep(5000);
      return true;
    }
    const choice = await root.showNextLessonCountdown(5);
    if (choice === "pause") {
      root.state.config.autoEnabled = false;
      await root.sendBg({ type: "LMS_BD_SAVE_CONFIG", patch: { autoEnabled: false } }).catch(() => {});
      root.updatePill("Paused by user before next lesson", "#94A3B8");
      return false;
    }
    return true;
  };

  root.moveToNextStageOrLesson = async function (preferredStage) {
    const order =
      preferredStage === "video"
        ? [/Hoàn thành chặng/i, /Bài đọc/i, /Trắc nghiệm/i, /Hoàn thành bài học/i, /Bài tiếp theo|Tiếp tục/i]
        : preferredStage === "read"
          ? [/Hoàn thành chặng/i, /Trắc nghiệm/i, /Hoàn thành bài học/i, /Bài tiếp theo/i]
          : [/Hoàn thành bài học/i, /Bài tiếp theo|Tiếp tục học|Học bài tiếp/i];

    for (const rx of order) {
      const btn = root.findPageButton(rx);
      if (btn) {
        const isLessonCompleteOrNext = /Hoàn thành bài học|Bài tiếp theo|Tiếp tục học|Học bài tiếp/i.test(
          root.norm(btn.textContent),
        );
        if (isLessonCompleteOrNext) {
          const go = await root.confirmNextLessonDelay();
          if (!go) return true;
        }
        const btnNow = root.findPageButton(rx) || btn;
        btnNow.click();
        await root.sleep(800);
        const followUp = root.findPageButton(/Bài tiếp theo|Tiếp tục học|Học bài tiếp/i);
        if (followUp) {
          if (!isLessonCompleteOrNext) {
            const go = await root.confirmNextLessonDelay();
            if (!go) return true;
          }
          followUp.click();
          await root.sleep(700);
        }
        if (preferredStage === "video" && root.detectActiveStage() === "video") {
          const tabBtn = root.findPageButton(/^Bài đọc$|^Trắc nghiệm$/i);
          if (tabBtn) {
            tabBtn.click();
            await root.sleep(600);
          }
        }
        return true;
      }
    }
    return false;
  };

  root.getReadingIframe = function () {
    return (
      document.querySelector('iframe[src*="/api/reading-html"]') ||
      [...document.querySelectorAll("iframe")].find((f) => {
        try {
          return f.contentDocument && f.contentDocument.URL !== "about:blank";
        } catch {
          return false;
        }
      }) ||
      null
    );
  };

  root.extractReadingContent = async function (lesson) {
    const parts = [];
    const ifr = root.getReadingIframe();
    if (ifr) {
      try {
        const txt = ifr.contentDocument?.body?.innerText?.trim();
        if (txt) parts.push(txt);
      } catch {}
    }
    if (parts.length === 0 && lesson?.reading?.htmlUrl) {
      const res = await fetch(`/api/reading-html?src=${encodeURIComponent(lesson.reading.htmlUrl.trim())}`, {
        credentials: "include",
      });
      if (res.ok) {
        const html = await res.text();
        const parsed = new DOMParser().parseFromString(html, "text/html");
        parsed.querySelectorAll("script, style").forEach((el) => el.remove());
        const txt = (parsed.body?.innerText || parsed.body?.textContent || "").trim();
        if (txt) parts.push(txt);
      }
    }
    const rawHtml = lesson?.reading?.content;
    if (rawHtml && !["Tài liệu HTML", "Tài liệu PDF", "Tài liệu bài đọc"].includes(rawHtml)) {
      const clean = root.stripHtml(rawHtml);
      if (clean && !parts.some((p) => p.includes(clean.slice(0, 80)))) parts.push(clean);
    }
    const section = document.querySelector("main section") || document.querySelector("section");
    if (section) {
      const clone = section.cloneNode(true);
      clone.querySelectorAll("aside, button, script, style").forEach((el) => el.remove());
      const domTxt = (clone.innerText || clone.textContent || "").trim();
      if (domTxt.length > 40 && !parts.some((p) => p.includes(domTxt.slice(0, 80)))) {
        parts.push(domTxt);
      }
    }
    return parts.join("\n\n---\n\n").trim();
  };
})();
