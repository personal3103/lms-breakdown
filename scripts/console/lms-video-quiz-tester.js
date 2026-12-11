// LMS Video Quiz API Tester
// Mục đích: Hỗ trợ kiểm thử và hoàn thành các câu hỏi Quiz trong bài học video LMS.
// Cách dùng: Mở DevTools (F12) -> tab Console -> Dán toàn bộ script và nhấn Enter.

(async () => {
  "use strict";

  if (window.__ytPostmanUI && typeof window.__ytPostmanUI.stop === "function") {
    window.__ytPostmanUI.stop();
  }

  const cleanups = [];
  const m = location.pathname.match(/\/lessons\/([^/]+)/);
  const lessonId = m ? m[1] : "<lessonId>";
  const endpointUrl = `${location.origin}/v1/student/progress/lessons/${lessonId}/video`;

  const fmt = (sec) => {
    const s = Math.floor(sec % 60);
    const mn = Math.floor(sec / 60);
    return `${String(mn).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  };
  const stripHtml = (h) => String(h || "").replace(/<[^>]*>/g, "").trim();

  function findBearerToken() {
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
  }

  async function apiFetch(url, options = {}) {
    let res = await fetch(url, { credentials: "include", ...options });
    if (res.status === 401) {
      const tk = findBearerToken();
      if (tk) {
        res = await fetch(url, {
          credentials: "include",
          ...options,
          headers: { ...(options.headers || {}), Authorization: `Bearer ${tk}` },
        });
      }
    }
    return res;
  }

  const lessonRes = await apiFetch(`/v1/student/progress/lessons/${lessonId}`);
  const lessonJson = lessonRes.ok ? await lessonRes.json() : null;
  const rawQuestions = lessonJson?.data?.lesson?.video?.questions || [];
  const videoProg = lessonJson?.data?.progress?.components?.video || {};
  const histAnswers = videoProg.answers || [];

  if (rawQuestions.length === 0) {
    console.warn("[LMS-Tester] Không tìm thấy câu hỏi nào từ API lesson.");
    return;
  }

  const questions = rawQuestions
    .slice()
    .sort((a, b) => a.timeInVideo - b.timeInVideo)
    .map((q, idx) => ({
      index: idx,
      id: q._id || q.id,
      timeInVideo: q.timeInVideo || 0,
      content: stripHtml(q.content),
      options: (q.options || []).map((o) => ({
        id: o._id || o.id,
        text: stripHtml(o.content),
      })),
    }));

  const wrongMap = {};
  const correctMap = {};
  questions.forEach((q) => { wrongMap[q.id] = new Set(); });

  histAnswers.forEach((a) => {
    if (!a || !wrongMap[a.questionId]) return;
    const ids = Array.isArray(a.selectedOptionIds) ? a.selectedOptionIds : [a.selectedOptionIds];
    if (a.isCorrect === true && ids[0]) {
      correctMap[a.questionId] = ids[0];
    } else if (a.isCorrect === false) {
      ids.forEach((id) => id && wrongMap[a.questionId].add(id));
    }
  });

  let selectedQIdx = Math.max(0, questions.findIndex((q) => !correctMap[q.id]));
  let selectedOptId = null;
  let watchPercent = 100;
  let showDoc = false;

  function getRemainingOptions(q) {
    const wrong = wrongMap[q.id] || new Set();
    return q.options.filter((o) => !wrong.has(o.id));
  }

  function ensureValidSelectedOption() {
    const q = questions[selectedQIdx];
    if (correctMap[q.id]) {
      selectedOptId = correctMap[q.id];
      return;
    }
    const rem = getRemainingOptions(q);
    if (rem.length === 0) {
      selectedOptId = null;
    } else if (!selectedOptId || !rem.some((o) => o.id === selectedOptId)) {
      selectedOptId = rem[0].id;
    }
  }

  // UI nổi (DOM thuần, tương thích Trusted Types)
  const hud = document.createElement("div");
  Object.assign(hud.style, {
    position: "fixed", bottom: "16px", left: "16px", zIndex: "2147483647",
    width: "470px", maxWidth: "calc(100vw - 32px)",
    background: "rgba(15, 23, 42, 0.97)", color: "#E2E8F0",
    border: "1px solid rgba(56, 189, 248, 0.55)", borderRadius: "12px",
    padding: "12px", fontFamily: "system-ui, -apple-system, sans-serif", fontSize: "12px",
    boxShadow: "0 14px 36px rgba(0,0,0,0.55)",
  });

  const header = document.createElement("div");
  Object.assign(header.style, { display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px", gap: "6px" });
  const titleEl = document.createElement("div");
  titleEl.textContent = "LMS Video Quiz Tester";
  Object.assign(titleEl.style, { fontWeight: "700", color: "#38BDF8", fontSize: "13px", flex: "1" });

  const docBtn = document.createElement("button");
  docBtn.textContent = "Đọc Doc";
  Object.assign(docBtn.style, { background: "#334155", color: "#F8FAFC", border: "none", borderRadius: "6px", padding: "3px 8px", fontSize: "11px", fontWeight: "600", cursor: "pointer" });

  const closeBtn = document.createElement("button");
  closeBtn.textContent = "Đóng";
  Object.assign(closeBtn.style, { background: "#991B1B", color: "#fff", border: "none", borderRadius: "6px", padding: "3px 8px", fontSize: "11px", cursor: "pointer" });
  closeBtn.addEventListener("click", () => window.__ytPostmanUI?.stop());
  header.append(titleEl, docBtn, closeBtn);

  // Khung tài liệu hướng dẫn (ẩn/hiện bằng nút Đọc Doc)
  const docBox = document.createElement("div");
  Object.assign(docBox.style, {
    display: "none", background: "#0F172A", border: "1px solid #38BDF8",
    borderRadius: "8px", padding: "9px 10px", marginBottom: "8px",
    fontSize: "11px", lineHeight: "1.55", color: "#CBD5E1",
    maxHeight: "200px", overflowY: "auto", whiteSpace: "pre-line",
  });
  docBox.textContent =
    "HƯỚNG DẪN SỬ DỤNG CÁC NÚT:\n" +
    "• Dropdown câu hỏi & ô số (100): Chọn câu hỏi theo mốc giây và % thời lượng xem (watchPercent).\n" +
    "• Kiểm thử: Gửi 1 request POST lên server để kiểm tra phương án đang chọn. Nếu ĐÚNG sẽ hiện ✅ và tự chuyển sang câu tiếp theo; nếu SAI sẽ gạch bỏ phương án đó.\n" +
    "• Chốt Video Done: Gửi payload { answers: [], watchPercent } để bật videoDone = true sau khi đủ các câu đúng (sau đó F5 để mở tab Bài đọc / Trắc nghiệm).\n" +
    "• Copy JSON: Copy JSON body chuẩn để dán vào tab Body -> raw -> JSON trên Postman.\n" +
    "• Copy Token: Copy Bearer Token phiên đăng nhập để dán vào Authorization -> Bearer Token trên Postman.\n" +
    "• Reset câu: Xóa đánh dấu Sai/Đúng tạm thời trên UI của câu đang chọn để test lại.";

  docBtn.addEventListener("click", () => {
    showDoc = !showDoc;
    docBox.style.display = showDoc ? "block" : "none";
    docBtn.textContent = showDoc ? "Ẩn Doc" : "Đọc Doc";
    docBtn.style.background = showDoc ? "#0284C7" : "#334155";
  });

  const controlsRow = document.createElement("div");
  Object.assign(controlsRow.style, { display: "flex", gap: "6px", marginBottom: "8px" });
  const qSelect = document.createElement("select");
  Object.assign(qSelect.style, {
    flex: "1", background: "#1E293B", color: "#F8FAFC", border: "1px solid #334155",
    borderRadius: "6px", padding: "5px 6px", fontSize: "11px",
  });
  questions.forEach((q, idx) => {
    const opt = document.createElement("option");
    opt.value = String(idx);
    qSelect.appendChild(opt);
  });
  qSelect.addEventListener("change", () => {
    selectedQIdx = Number(qSelect.value) || 0;
    selectedOptId = null;
    ensureValidSelectedOption();
    renderUI();
  });

  function refreshSelectLabels() {
    questions.forEach((q, idx) => {
      const opt = qSelect.options[idx];
      if (!opt) return;
      const prefix = correctMap[q.id] ? "✅ " : "";
      opt.textContent = `${prefix}Câu ${idx + 1} (${fmt(q.timeInVideo)}) - ${q.content.slice(0, 35)}...`;
    });
    qSelect.value = String(selectedQIdx);
  }

  const wpInput = document.createElement("input");
  wpInput.type = "number";
  wpInput.min = "0";
  wpInput.max = "100";
  wpInput.value = String(watchPercent);
  wpInput.title = "watchPercent";
  Object.assign(wpInput.style, {
    width: "56px", background: "#1E293B", color: "#F8FAFC", border: "1px solid #334155",
    borderRadius: "6px", padding: "5px 6px", fontSize: "11px", textAlign: "center",
  });
  wpInput.addEventListener("input", () => {
    watchPercent = Math.max(0, Math.min(100, Number(wpInput.value) || 0));
    renderJSONOnly();
  });
  controlsRow.append(qSelect, wpInput);

  const optListEl = document.createElement("div");
  Object.assign(optListEl.style, { display: "flex", flexDirection: "column", gap: "4px", marginBottom: "8px", maxHeight: "145px", overflowY: "auto" });

  const preEl = document.createElement("pre");
  Object.assign(preEl.style, {
    background: "#020617", color: "#A7F3D0", padding: "8px", borderRadius: "8px",
    fontSize: "11px", margin: "0 0 8px 0", maxHeight: "120px", overflow: "auto",
    border: "1px solid #1E293B", whiteSpace: "pre-wrap", wordBreak: "break-all",
  });

  const resultEl = document.createElement("div");
  Object.assign(resultEl.style, {
    display: "none", padding: "7px 9px", borderRadius: "8px", marginBottom: "8px",
    fontSize: "11px", lineHeight: "1.45", border: "1px solid #334155", whiteSpace: "pre-line",
  });

  const btnRow = document.createElement("div");
  Object.assign(btnRow.style, { display: "flex", gap: "6px", flexWrap: "wrap" });
  const makeBtn = (txt, bg, onClick) => {
    const b = document.createElement("button");
    b.textContent = txt;
    Object.assign(b.style, { background: bg, color: "#fff", border: "none", borderRadius: "6px", padding: "6px 9px", fontSize: "11px", fontWeight: "600", cursor: "pointer" });
    b.addEventListener("click", onClick);
    return b;
  };

  async function finalizeVideoDone() {
    const tk = findBearerToken();
    const res = await fetch(endpointUrl, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        ...(tk ? { Authorization: `Bearer ${tk}` } : {}),
      },
      body: JSON.stringify({ answers: [], watchPercent }),
    });
    const json = await res.json().catch(() => ({}));
    const vid = json?.data?.progress?.components?.video || {};
    console.log("[Finalize Video Done]", json);
    return { status: res.status, done: Boolean(vid.done), watchPercent: vid.watchPercent };
  }

  const testBtn = makeBtn("Kiểm thử", "#16A34A", async () => {
    if (!selectedOptId) return;
    testBtn.disabled = true;
    testBtn.textContent = "Đang kiểm thử...";
    try {
      const payload = buildPayload();
      const tk = findBearerToken();
      const res = await fetch(endpointUrl, {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          ...(tk ? { Authorization: `Bearer ${tk}` } : {}),
        },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => ({}));
      const q = questions[selectedQIdx];
      const itemRes = (json?.data?.results || []).find((r) => r.questionId === q.id);
      const vid = json?.data?.progress?.components?.video || {};
      const ok = itemRes?.isCorrect === true;

      let statusText =
        `Status: ${res.status} | Câu ${selectedQIdx + 1}: ${ok ? "✅ ĐÚNG (isCorrect: true)" : "❌ SAI (isCorrect: false)"}\n` +
        `videoDone: ${Boolean(vid.done)} | watchPercent: ${vid.watchPercent ?? "-"} | correctIds: ${(vid.correctQuestionIds || []).length}/${questions.length}`;

      if (ok) {
        correctMap[q.id] = selectedOptId;
        const allDone = questions.every((item) => Boolean(correctMap[item.id]));
        if (allDone && !vid.done) {
          const fin = await finalizeVideoDone();
          statusText += `\n🎉 Đủ ${questions.length}/${questions.length} câu! Đã chốt videoDone: ${fin.done} (F5 để qua tab tiếp theo)`;
        }
        renderUI();

        const nextIdx = questions.findIndex((item, i) => i > selectedQIdx && !correctMap[item.id]);
        const fallbackIdx = nextIdx !== -1 ? nextIdx : questions.findIndex((item) => !correctMap[item.id]);
        if (fallbackIdx !== -1 && fallbackIdx !== selectedQIdx) {
          setTimeout(() => {
            selectedQIdx = fallbackIdx;
            selectedOptId = null;
            ensureValidSelectedOption();
            renderUI();
          }, 600);
        }
      } else {
        wrongMap[q.id].add(selectedOptId);
        selectedOptId = null;
        ensureValidSelectedOption();
        renderUI();
      }

      resultEl.style.display = "block";
      resultEl.style.background = ok ? "rgba(22, 163, 74, 0.2)" : "rgba(220, 38, 38, 0.2)";
      resultEl.style.borderColor = ok ? "#22C55E" : "#EF4444";
      resultEl.textContent = statusText;
      console.log("[Quiz-Test Response]", json);
    } catch (err) {
      resultEl.style.display = "block";
      resultEl.style.background = "rgba(220, 38, 38, 0.2)";
      resultEl.textContent = `Lỗi: ${err}`;
    } finally {
      testBtn.disabled = false;
      testBtn.textContent = "Kiểm thử";
    }
  });

  const finalizeBtn = makeBtn("Chốt Video Done", "#0D9488", async () => {
    finalizeBtn.disabled = true;
    finalizeBtn.textContent = "Đang chốt...";
    try {
      const fin = await finalizeVideoDone();
      resultEl.style.display = "block";
      resultEl.style.background = fin.done ? "rgba(22, 163, 74, 0.2)" : "rgba(245, 158, 11, 0.2)";
      resultEl.style.borderColor = fin.done ? "#22C55E" : "#F59E0B";
      resultEl.textContent = `Chốt Video Done (answers: []): status ${fin.status} | videoDone: ${fin.done} | watchPercent: ${fin.watchPercent}`;
    } finally {
      finalizeBtn.disabled = false;
      finalizeBtn.textContent = "Chốt Video Done";
    }
  });

  const copyBodyBtn = makeBtn("Copy JSON", "#0284C7", () => {
    navigator.clipboard?.writeText(preEl.textContent || "").then(() => {
      copyBodyBtn.textContent = "Đã Copy!";
      setTimeout(() => { copyBodyBtn.textContent = "Copy JSON"; }, 1000);
    });
  });

  const copyTokenBtn = makeBtn("Copy Token", "#7C3AED", () => {
    const tk = findBearerToken();
    if (!tk) return;
    navigator.clipboard?.writeText(tk).then(() => {
      copyTokenBtn.textContent = "Đã Copy!";
      setTimeout(() => { copyTokenBtn.textContent = "Copy Token"; }, 1000);
    });
  });

  const resetBtn = makeBtn("Reset câu", "#475569", () => {
    const q = questions[selectedQIdx];
    wrongMap[q.id].clear();
    delete correctMap[q.id];
    selectedOptId = null;
    ensureValidSelectedOption();
    renderUI();
  });

  btnRow.append(testBtn, finalizeBtn, copyBodyBtn, copyTokenBtn, resetBtn);
  hud.append(header, docBox, controlsRow, optListEl, preEl, resultEl, btnRow);
  document.body.appendChild(hud);
  cleanups.push(() => hud.remove());

  function buildPayload() {
    const q = questions[selectedQIdx];
    return {
      answers: [
        {
          questionId: q.id,
          selectedOptionIds: selectedOptId ? [selectedOptId] : [],
        },
      ],
      watchPercent,
    };
  }

  function renderJSONOnly() {
    preEl.textContent = JSON.stringify(buildPayload(), null, 2);
  }

  function renderUI() {
    refreshSelectLabels();
    const q = questions[selectedQIdx];
    const wrong = wrongMap[q.id] || new Set();
    const correctId = correctMap[q.id];
    while (optListEl.firstChild) optListEl.removeChild(optListEl.firstChild);

    q.options.forEach((o, i) => {
      const isCorrect = correctId === o.id;
      const isWrong = wrong.has(o.id);
      const isActive = o.id === selectedOptId;
      const item = document.createElement("div");
      Object.assign(item.style, {
        display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px",
        padding: "5px 8px", borderRadius: "6px", cursor: isWrong ? "not-allowed" : "pointer",
        background: isCorrect
          ? "rgba(22, 163, 74, 0.25)"
          : isActive
            ? "rgba(2, 132, 199, 0.25)"
            : "#1E293B",
        border: isCorrect
          ? "1px solid #22C55E"
          : isActive
            ? "1px solid #38BDF8"
            : "1px solid #334155",
        opacity: isWrong ? "0.45" : "1",
      });

      const label = document.createElement("span");
      label.textContent = `${i + 1}. ${o.text}`;
      Object.assign(label.style, {
        flex: "1", fontSize: "11px",
        textDecoration: isWrong ? "line-through" : "none",
      });

      item.addEventListener("click", () => {
        if (isWrong) return;
        selectedOptId = o.id;
        renderUI();
      });

      const badge = document.createElement("span");
      badge.textContent = isCorrect
        ? "✅ Đáp án đúng"
        : isWrong
          ? "Đã loại"
          : isActive
            ? "Đang chọn"
            : "Chọn";
      Object.assign(badge.style, {
        fontSize: "10px", fontWeight: "700",
        color: isCorrect ? "#4ADE80" : isWrong ? "#F87171" : isActive ? "#38BDF8" : "#94A3B8",
      });

      item.append(label, badge);
      optListEl.appendChild(item);
    });

    renderJSONOnly();
  }

  ensureValidSelectedOption();
  renderUI();

  window.__ytPostmanUI = {
    endpoint: endpointUrl,
    questions,
    stop() {
      cleanups.forEach((fn) => { try { fn(); } catch {} });
      cleanups.length = 0;
      delete window.__ytPostmanUI;
      console.log("%c[LMS-Tester] Đã đóng.", "color:#94A3B8");
    },
  };
})();
