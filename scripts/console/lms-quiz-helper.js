// LMS Quiz AI Helper (Trắc nghiệm)
// Mục đích: Tải toàn bộ câu hỏi Quiz từ API + ngữ cảnh bài đọc, gửi 1 request lên 9Router (qua cors-proxy-9router.py),
//           tự động tick đáp án trên UI và hỗ trợ nộp bài.
// Cách dùng: Chạy cors-proxy-9router.py -> Mở tab Trắc nghiệm -> F12 Console -> Dán script và Enter.

(async () => {
  "use strict";

  if (window.__lmsQuizHelper && typeof window.__lmsQuizHelper.stop === "function") {
    window.__lmsQuizHelper.stop();
  }

  const STORAGE_KEY = "lms_reading_helper_cfg_v2";
  const DEFAULT_CFG = {
    baseUrl: "http://localhost:20129/v1",
    apiKey: "sk-78bf283787fcd71a-imb7zq-b316a97a",
    model: "",
  };

  function loadCfg() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? { ...DEFAULT_CFG, ...JSON.parse(raw) } : { ...DEFAULT_CFG };
    } catch {
      return { ...DEFAULT_CFG };
    }
  }

  function saveCfg(cfg) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
    } catch {}
  }

  const cfg = loadCfg();
  const cleanups = [];
  const m = location.pathname.match(/\/lessons\/([^/]+)/);
  const lessonId = m ? m[1] : "";
  if (!lessonId) {
    console.warn("[Quiz-Helper] Không tìm thấy lessonId trong URL.");
    return;
  }

  const SYSTEM_PROMPT = `Bạn là trợ lý giải bài kiểm tra trắc nghiệm IT học thuật.
Quy tắc:
1. Đọc kỹ toàn bộ ngữ cảnh bài đọc được cung cấp (nếu có) và từng câu hỏi cùng tất cả các lựa chọn A, B, C, D.
2. Phân tích chính xác logic, code, tên file, kết quả chạy lệnh theo đúng tài liệu bài học.
3. Với mỗi câu hỏi:
   - Nếu type là SINGLE_CHOICE: chọn đúng 1 chữ cái (ví dụ: ["A"]).
   - Nếu type là MULTIPLE_CHOICE: chọn tất cả các chữ cái đúng (ví dụ: ["A", "C"]).
4. Chỉ trả về DUY NHẤT một JSON object hợp lệ (không giải thích ngoài JSON) theo cấu trúc:
{
  "answers": [
    { "index": 1, "questionId": "<id>", "reason": "<phân tích ngắn gọn 1 câu dựa trên bài đọc>", "selectedLetters": ["A"] }
  ]
}`;

  const stripHtml = (h) => String(h || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
    const tk = findBearerToken();
    const headers = {
      ...(options.headers || {}),
      ...(tk ? { Authorization: `Bearer ${tk}` } : {}),
    };
    return fetch(url, { credentials: "include", ...options, headers });
  }

  // 1. Tải lesson + toàn bộ câu hỏi quiz từ API
  let lessonData = null;
  let quizData = null;
  let questions = [];
  let selectedMap = {}; // questionId -> [optionId, ...]
  let correctMap = {}; // questionId -> [optionId, ...] (các câu đã chắc chắn đúng)
  let wrongMap = {}; // questionId -> Set<optionId> (các đáp án đã sai cần loại bỏ)
  let lastSubmitResult = null;
  let availableModels = [];

  // Bắt response từ POST /quiz khi web tự nộp để lấy chi tiết câu đúng/sai & số lượt còn lại
  const origFetch = window.fetch;
  window.fetch = async function (input, init) {
    const res = await origFetch.apply(this, arguments);
    try {
      const url = typeof input === "string" ? input : input?.url || "";
      const method = (init?.method || input?.method || "GET").toUpperCase();
      if (method === "POST" && url.includes(`/lessons/${lessonId}/quiz`)) {
        const clone = res.clone();
        clone.json().then((json) => {
          const data = json?.data || json;
          if (data?.result) {
            lastSubmitResult = data.result;
            recordAttemptFeedback(data.result, data.progress);
          }
        }).catch(() => {});
      }
    } catch {}
    return res;
  };
  cleanups.push(() => { window.fetch = origFetch; });

  function recordAttemptFeedback(result, progress) {
    const items =
      result?.results ||
      result?.answers ||
      result?.questionResults ||
      progress?.components?.quiz?.latestAnswers ||
      [];
    if (Array.isArray(items)) {
      items.forEach((it) => {
        const qid = it?.questionId;
        if (!qid) return;
        const chosen = Array.isArray(it.selectedOptionIds) && it.selectedOptionIds.length
          ? it.selectedOptionIds
          : selectedMap[qid] || [];
        if (it.isCorrect === true && chosen.length) {
          correctMap[qid] = chosen;
        } else if (it.isCorrect === false && chosen.length) {
          if (!wrongMap[qid]) wrongMap[qid] = new Set();
          chosen.forEach((oid) => wrongMap[qid].add(oid));
        }
      });
    }
  }

  async function loadQuizAndLesson() {
    const res = await apiFetch(`/v1/student/progress/lessons/${lessonId}`);
    if (!res.ok) throw new Error(`HTTP ${res.status} khi tải lesson`);
    const json = await res.json();
    lessonData = json?.data?.lesson || {};
    const quizId = lessonData.quizId || lessonData.quiz?._id || lessonData.quiz?.id;
    if (!quizId) throw new Error("Bài học này không có quizId.");

    const qRes = await apiFetch(`/v1/student/quizzes/${quizId}`);
    if (!qRes.ok) throw new Error(`HTTP ${qRes.status} khi tải quiz`);
    const qJson = await qRes.json();
    quizData = qJson?.data || qJson || {};

    questions = (quizData.questions || []).map((q, idx) => ({
      index: idx,
      id: q._id || q.id,
      type: q.type || "SINGLE_CHOICE",
      content: stripHtml(q.content),
      options: (q.options || []).map((o, oi) => ({
        letter: String.fromCharCode(65 + oi),
        id: o._id || o.id,
        text: stripHtml(o.content),
      })),
    }));
  }

  try {
    await loadQuizAndLesson();
  } catch (e) {
    console.warn("[Quiz-Helper] Lỗi tải quiz:", e);
  }

  // 2. Lấy thêm ngữ cảnh bài đọc của cùng lesson (nếu có) để AI trả lời chuẩn 100%
  async function extractLessonReadingContext() {
    const htmlUrl = lessonData?.reading?.htmlUrl?.trim();
    if (htmlUrl) {
      try {
        const res = await fetch(`/api/reading-html?src=${encodeURIComponent(htmlUrl)}`, { credentials: "include" });
        if (res.ok) {
          const html = await res.text();
          const parsed = new DOMParser().parseFromString(html, "text/html");
          parsed.querySelectorAll("script, style").forEach((el) => el.remove());
          const txt = (parsed.body?.innerText || parsed.body?.textContent || "").trim();
          if (txt) return txt;
        }
      } catch {}
    }
    const raw = lessonData?.reading?.content;
    if (raw && raw !== "Tài liệu HTML" && raw !== "Tài liệu PDF" && raw !== "Tài liệu bài đọc") {
      return stripHtml(raw);
    }
    return "";
  }

  // 3. 9Router API (SSE + JSON + Auto-sync combo)
  async function fetchAvailableModels(autoSelect = true) {
    const base = cfg.baseUrl.replace(/\/+$/, "");
    const res = await fetch(`${base}/models`, {
      headers: cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey.trim()}` } : {},
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json?.error?.message || `9router /models HTTP ${res.status}`);
    const list = (json?.data || []).filter((m) => m?.id);
    list.sort((a, b) => (b.owned_by === "combo" ? 1 : 0) - (a.owned_by === "combo" ? 1 : 0));
    availableModels = list;
    if (autoSelect && list.length > 0) {
      const stillValid = list.some((m) => m.id === cfg.model);
      if (!cfg.model || !stillValid) {
        cfg.model = list[0].id;
        saveCfg(cfg);
      }
    }
    return list;
  }

  function parseChatCompletionResponse(rawText) {
    const trimmed = (rawText || "").trim();
    if (!trimmed) return { text: "", error: "Empty response from 9router" };
    if (trimmed.startsWith("data:")) {
      let fullContent = "";
      let errMsg = "";
      for (const line of trimmed.split(/\r?\n/)) {
        const l = line.trim();
        if (!l.startsWith("data:")) continue;
        const payload = l.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        try {
          const chunk = JSON.parse(payload);
          if (chunk?.error?.message) errMsg = chunk.error.message;
          const delta = chunk?.choices?.[0]?.delta;
          if (typeof delta?.content === "string") fullContent += delta.content;
          else if (typeof chunk?.choices?.[0]?.message?.content === "string") fullContent += chunk.choices[0].message.content;
        } catch {}
      }
      if (errMsg && !fullContent) return { text: "", error: errMsg };
      return { text: fullContent.trim(), error: null };
    }
    try {
      const json = JSON.parse(trimmed);
      if (json?.error?.message) return { text: "", error: json.error.message };
      return { text: json?.choices?.[0]?.message?.content?.trim() || "", error: null };
    } catch {
      return { text: "", error: `Invalid JSON: ${trimmed.slice(0, 160)}` };
    }
  }

  async function call9Router(messages) {
    if (!cfg.model) await fetchAvailableModels(true);
    if (!cfg.model) throw new Error("Không tìm thấy combo/model khả dụng từ 9router.");

    const doReq = async (modelId) => {
      const base = cfg.baseUrl.replace(/\/+$/, "");
      const res = await fetch(`${base}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey.trim()}` } : {}),
        },
        body: JSON.stringify({ model: modelId, stream: false, temperature: 0.1, messages }),
      });
      const rawText = await res.text();
      return { res, parsed: parseChatCompletionResponse(rawText) };
    };

    let { res, parsed } = await doReq(cfg.model.trim());
    if (!res.ok && (res.status === 400 || res.status === 403 || res.status === 404)) {
      const prevModel = cfg.model;
      await fetchAvailableModels(true).catch(() => []);
      if (cfg.model && cfg.model !== prevModel) {
        syncModelSelectUI();
        ({ res, parsed } = await doReq(cfg.model.trim()));
      }
    }
    if (!res.ok || parsed.error) throw new Error(parsed.error || `9router HTTP ${res.status}`);
    if (!parsed.text) throw new Error("AI trả về nội dung rỗng.");
    return parsed.text;
  }

  function parseQuizBatchJson(aiText) {
    let cleaned = String(aiText || "").trim();
    const fence = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) cleaned = fence[1].trim();
    const objMatch = cleaned.match(/\{[\s\S]*\}/);
    if (objMatch) cleaned = objMatch[0];

    const parsed = JSON.parse(cleaned);
    const arr = Array.isArray(parsed) ? parsed : parsed?.answers;
    if (!Array.isArray(arr)) throw new Error("JSON không có mảng answers.");

    const out = {};
    questions.forEach((q, idx) => {
      if (correctMap[q.id]?.length) {
        out[q.id] = correctMap[q.id];
        return;
      }
      const item =
        arr.find((x) => x?.questionId === q.id) ||
        arr.find((x) => Number(x?.index) === q.index + 1) ||
        arr[idx];
      if (!item) return;
      const letters = Array.isArray(item.selectedLetters)
        ? item.selectedLetters
        : item.choice
          ? [item.choice]
          : [];
      const wrongSet = wrongMap[q.id] || new Set();
      let optIds = letters
        .map((lt) => {
          const upper = String(lt || "").trim().toUpperCase();
          return q.options.find((o) => o.letter === upper)?.id;
        })
        .filter((id) => id && !wrongSet.has(id));

      // Nếu AI vẫn chọn trúng đáp án đã bị loại, fallback sang lựa chọn hợp lệ đầu tiên chưa sai
      if (optIds.length === 0) {
        const fallback = q.options.find((o) => !wrongSet.has(o.id));
        if (fallback) optIds = [fallback.id];
      }
      if (optIds.length > 0) out[q.id] = optIds;
    });
    return out;
  }

  // 4. Tự động tick đáp án trên UI Quiz (khớp theo nội dung câu hỏi & đáp án đang hiển thị, chống xáo trộn thứ tự)
  async function autoClickOptionsInUI() {
    const norm = (s) => String(s || "").replace(/\s+/g, " ").trim();
    const visibleButtons = () =>
      [...document.querySelectorAll("button")].filter((b) => !hud.contains(b));

    const findNavBtn = (regex) =>
      visibleButtons().find((b) => !b.disabled && regex.test(norm(b.textContent)));

    // Quay về Câu 1 trước nếu đang ở câu sau
    for (let step = 0; step < questions.length + 2; step++) {
      const prevBtn = findNavBtn(/Câu trước/i);
      if (!prevBtn) break;
      prevBtn.click();
      await sleep(90);
    }

    let clickedCount = 0;
    const seenQIds = new Set();

    for (let step = 0; step < questions.length + 2; step++) {
      const hudText = norm(hud.innerText);
      const pageText = norm(document.body.innerText).replace(hudText, "");

      const matchedQ = questions.find((q) => {
        const snippet = norm(q.content).slice(0, 35);
        return snippet && pageText.includes(snippet);
      });

      if (matchedQ && !seenQIds.has(matchedQ.id)) {
        seenQIds.add(matchedQ.id);
        const chosenIds = selectedMap[matchedQ.id] || [];
        const candidates = [
          ...document.querySelectorAll('button, label, [role="radio"], [role="checkbox"], [role="option"], [class*="cursor-pointer"]'),
        ].filter((el) => !hud.contains(el) && el.offsetParent !== null);

        for (const oid of chosenIds) {
          const opt = matchedQ.options.find((o) => o.id === oid);
          if (!opt) continue;
          const targetTxt = norm(opt.text);
          const snippet = targetTxt.slice(0, 35);

          const matches = candidates.filter((el) => {
            const t = norm(el.innerText || el.textContent);
            return t.includes(snippet) && t.length < targetTxt.length + 40;
          });
          const bestEl = matches.sort((a, b) => (a.innerText || a.textContent).length - (b.innerText || b.textContent).length)[0];
          if (bestEl) {
            bestEl.click();
            clickedCount++;
            await sleep(80);
          }
        }
      }

      const nextBtn = findNavBtn(/Câu sau/i);
      if (!nextBtn) break;
      nextBtn.click();
      await sleep(120);
    }
    return clickedCount;
  }

  // 5. UI HUD
  const hud = document.createElement("div");
  Object.assign(hud.style, {
    position: "fixed", bottom: "16px", left: "16px", zIndex: "2147483647",
    width: "490px", maxWidth: "calc(100vw - 32px)",
    background: "rgba(15, 23, 42, 0.97)", color: "#E2E8F0",
    border: "1px solid rgba(56, 189, 248, 0.55)", borderRadius: "12px",
    padding: "12px", fontFamily: "system-ui, -apple-system, sans-serif", fontSize: "12px",
    boxShadow: "0 14px 36px rgba(0,0,0,0.55)",
  });

  const header = document.createElement("div");
  Object.assign(header.style, { display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px", gap: "6px" });
  const titleEl = document.createElement("div");
  titleEl.textContent = `LMS Quiz AI Helper (${questions.length} câu)`;
  Object.assign(titleEl.style, { fontWeight: "700", color: "#38BDF8", fontSize: "13px", flex: "1" });

  const closeBtn = document.createElement("button");
  closeBtn.textContent = "Đóng";
  Object.assign(closeBtn.style, { background: "#991B1B", color: "#fff", border: "none", borderRadius: "6px", padding: "3px 8px", fontSize: "11px", cursor: "pointer" });
  closeBtn.addEventListener("click", () => window.__lmsQuizHelper?.stop());
  header.append(titleEl, closeBtn);

  const cfgGrid = document.createElement("div");
  Object.assign(cfgGrid.style, { display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px", marginBottom: "8px" });

  const makeInput = (ph, val, type = "text") => {
    const inp = document.createElement("input");
    inp.type = type;
    inp.placeholder = ph;
    inp.value = val;
    Object.assign(inp.style, {
      background: "#1E293B", color: "#F8FAFC", border: "1px solid #334155",
      borderRadius: "6px", padding: "5px 7px", fontSize: "11px", width: "100%", boxSizing: "border-box",
    });
    return inp;
  };

  const baseUrlInp = makeInput("9router Base URL", cfg.baseUrl);
  const apiKeyInp = makeInput("9router API Key", cfg.apiKey, "password");

  const modelSelect = document.createElement("select");
  Object.assign(modelSelect.style, {
    background: "#1E293B", color: "#F8FAFC", border: "1px solid #334155",
    borderRadius: "6px", padding: "5px 6px", fontSize: "11px", flex: "1", minWidth: "0",
  });

  function syncModelSelectUI() {
    while (modelSelect.firstChild) modelSelect.removeChild(modelSelect.firstChild);
    if (availableModels.length === 0) {
      const opt = document.createElement("option");
      opt.value = cfg.model || "";
      opt.textContent = cfg.model || "(Chưa tải combo/model)";
      modelSelect.appendChild(opt);
      return;
    }
    availableModels.forEach((m) => {
      const opt = document.createElement("option");
      opt.value = m.id;
      opt.textContent = `${m.owned_by === "combo" ? "[combo] " : ""}${m.id}`;
      modelSelect.appendChild(opt);
    });
    if (cfg.model && availableModels.some((m) => m.id === cfg.model)) {
      modelSelect.value = cfg.model;
    }
  }

  modelSelect.addEventListener("change", () => {
    cfg.model = modelSelect.value;
    saveCfg(cfg);
  });

  const syncCfg = () => {
    cfg.baseUrl = baseUrlInp.value.trim();
    cfg.apiKey = apiKeyInp.value.trim();
    saveCfg(cfg);
  };
  baseUrlInp.addEventListener("input", syncCfg);
  apiKeyInp.addEventListener("input", syncCfg);
  apiKeyInp.addEventListener("change", () => refreshModelsUI(false));

  const makeBtn = (txt, bg, onClick) => {
    const b = document.createElement("button");
    b.textContent = txt;
    Object.assign(b.style, {
      background: bg, color: "#fff", border: "none", borderRadius: "6px",
      padding: "6px 9px", fontSize: "11px", fontWeight: "600", cursor: "pointer",
    });
    b.addEventListener("click", onClick);
    return b;
  };

  async function refreshModelsUI(showMsg = true) {
    loadModelsBtn.disabled = true;
    loadModelsBtn.textContent = "...";
    try {
      const list = await fetchAvailableModels(true);
      syncModelSelectUI();
      if (showMsg) setStatus(`Đã đồng bộ ${list.length} combo/model (${cfg.model || "-"})`, "#38BDF8");
    } catch (e) {
      syncModelSelectUI();
      if (showMsg) setStatus(`Không tải được models: ${e.message}`, "#EF4444");
    } finally {
      loadModelsBtn.disabled = false;
      loadModelsBtn.textContent = "Sync";
    }
  }

  const modelsRow = document.createElement("div");
  Object.assign(modelsRow.style, { display: "flex", gap: "4px", gridColumn: "1 / -1" });
  const loadModelsBtn = makeBtn("Sync", "#475569", () => refreshModelsUI(true));
  modelsRow.append(modelSelect, loadModelsBtn);
  cfgGrid.append(baseUrlInp, apiKeyInp, modelsRow);

  const infoEl = document.createElement("div");
  Object.assign(infoEl.style, {
    background: "#020617", border: "1px solid #1E293B", borderRadius: "8px",
    padding: "8px", marginBottom: "8px", maxHeight: "175px", overflowY: "auto",
    fontSize: "11px", lineHeight: "1.45", whiteSpace: "pre-wrap", color: "#CBD5E1",
  });

  const statusEl = document.createElement("div");
  Object.assign(statusEl.style, {
    display: "none", padding: "6px 8px", borderRadius: "8px", marginBottom: "8px",
    fontSize: "11px", lineHeight: "1.45", border: "1px solid #334155", whiteSpace: "pre-line",
  });

  function setStatus(msg, border = "#38BDF8") {
    statusEl.style.display = "block";
    statusEl.style.borderColor = border;
    statusEl.style.background = border === "#EF4444" ? "rgba(220,38,38,0.18)" : border === "#22C55E" ? "rgba(22,163,74,0.18)" : "rgba(2,132,199,0.15)";
    statusEl.textContent = msg;
  }

  function renderPreview() {
    if (!questions.length) {
      infoEl.textContent = "Không tìm thấy câu hỏi Quiz nào.";
      return;
    }
    infoEl.textContent = questions
      .map((q) => {
        const chosenIds = selectedMap[q.id] || [];
        const chosenText = chosenIds.length
          ? chosenIds
              .map((oid) => {
                const o = q.options.find((x) => x.id === oid);
                return o ? o.text : oid;
              })
              .join(" | ")
          : "Chưa chọn";
        return `Câu ${q.index + 1}: ${q.content.slice(0, 100)}...\n→ Chọn: ${chosenText}`;
      })
      .join("\n\n");
  }

  async function solveAndFillOnce(attemptNote = "") {
    if (!questions.length) await loadQuizAndLesson();
    const readingCtx = await extractLessonReadingContext();
    const pendingQuestions = questions.filter((q) => !(correctMap[q.id]?.length));
    if (pendingQuestions.length === 0) {
      questions.forEach((q) => {
        selectedMap[q.id] = correctMap[q.id];
      });
      renderPreview();
      return await autoClickOptionsInUI();
    }

    setStatus(
      `Đang gửi 1 request cho ${pendingQuestions.length}/${questions.length} câu Quiz (${readingCtx ? `kèm ${readingCtx.length} ký tự bài đọc` : "không có bài đọc"}) lên ${cfg.model || "auto"}...`,
    );

    const qBlock = pendingQuestions
      .map((q) => {
        const wrongSet = wrongMap[q.id] || new Set();
        const opts = q.options
          .map((o) => `  ${o.letter}. ${o.text}${wrongSet.has(o.id) ? " [ĐÃ SAI - LOẠI BỎ, KHÔNG CHỌN]" : ""}`)
          .join("\n");
        const prevChosen = selectedMap[q.id]?.length
          ? `\n(Lần trước đã chọn: ${selectedMap[q.id].map((oid) => q.options.find((o) => o.id === oid)?.letter || oid).join(", ")})`
          : "";
        return `Câu ${q.index + 1} (questionId: "${q.id}", type: "${q.type}"):\n${q.content}\n${opts}${prevChosen}`;
      })
      .join("\n\n");

    const userPrompt =
      (readingCtx ? `NGỮ CẢNH BÀI ĐỌC LIÊN QUAN:\n"""\n${readingCtx.slice(0, 100000)}\n"""\n\n` : "") +
      (attemptNote ? `LƯU Ý TỪ LẦN NỘP TRƯỚC:\n${attemptNote}\n\n` : "") +
      `DANH SÁCH CÂU HỎI TRẮC NGHIỆM:\n${qBlock}`;

    const raw = await call9Router([
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: userPrompt },
    ]);
    selectedMap = parseQuizBatchJson(raw);
    renderPreview();
    return await autoClickOptionsInUI();
  }

  async function waitPostSubmitAction(maxRetriesLeft) {
    for (let attempt = 0; attempt < 12; attempt++) {
      const btns = [...document.querySelectorAll("button")].filter((b) => !hud.contains(b) && !b.disabled);
      const completeBtn = btns.find((b) =>
        /Hoàn thành bài học|Bài tiếp theo|Tiếp tục học|Học bài tiếp/i.test((b.textContent || "").trim()),
      );
      if (completeBtn) {
        completeBtn.click();
        await sleep(800);
        const nextBtn = [...document.querySelectorAll("button")].find(
          (b) => !hud.contains(b) && !b.disabled && /Bài tiếp theo|Học bài tiếp|Tiếp tục/i.test((b.textContent || "").trim()),
        );
        if (nextBtn) nextBtn.click();
        return "passed";
      }

      const retryBtn = btns.find((b) => /^Làm lại$/i.test((b.textContent || "").trim()));
      if (retryBtn) {
        if (maxRetriesLeft > 0) {
          retryBtn.click();
          await sleep(600);
          return "retry";
        }
        return "stopped_no_retries";
      }
      await sleep(400);
    }
    return "unknown";
  }

  const solveBtn = makeBtn("1. AI Giải & Tick UI", "#7C3AED", async () => {
    if (!cfg.apiKey) {
      setStatus("Vui lòng nhập API Key 9router.", "#EF4444");
      return;
    }
    solveBtn.disabled = true;
    solveBtn.textContent = "Đang giải...";
    try {
      const maxAutoRetries = 2;
      for (let retryIdx = 0; retryIdx <= maxAutoRetries; retryIdx++) {
        const note =
          retryIdx > 0 && lastSubmitResult
            ? `Lần trước chỉ đạt ${lastSubmitResult.score ?? "?"}% (${lastSubmitResult.correctCount ?? "?"}/${lastSubmitResult.totalCount ?? questions.length}). Hãy loại bỏ các đáp án đánh dấu [ĐÃ SAI - LOẠI BỎ] và kiểm tra thật kỹ lại các câu chưa chắc chắn.`
            : "";

        const clicked = await solveAndFillOnce(note);
        if (!autoChk.checked || clicked < questions.length) {
          setStatus(
            `Đã giải ${Object.keys(selectedMap).length}/${questions.length} câu và tự động tick ${clicked} đáp án trên UI. Kiểm tra lại rồi bấm '2. Nộp Quiz (API)' hoặc nút Nộp trên web.`,
            "#22C55E",
          );
          break;
        }

        setStatus(`Đã giải & tick ${clicked}/${questions.length} câu (lần ${retryIdx + 1}). Đang tự động nộp...`, "#38BDF8");
        await sleep(300);
        lastSubmitResult = null;
        await submitQuizViaWebOrApi(true);
        const outcome = await waitPostSubmitAction(maxAutoRetries - retryIdx);
        if (outcome === "passed") {
          setStatus("🎉 Đã đạt 100% và bấm Hoàn thành / Chuyển bài!", "#22C55E");
          break;
        }
        if (outcome !== "retry") {
          break;
        }
        setStatus(`Chưa đạt (${lastSubmitResult?.score ?? "?"}%). Đã bấm 'Làm lại', đang loại đáp án sai & giải lại lần ${retryIdx + 2}...`, "#F59E0B");
      }
    } catch (e) {
      setStatus(`Lỗi AI: ${e.message}`, "#EF4444");
    } finally {
      solveBtn.disabled = false;
      solveBtn.textContent = "1. AI Giải & Tick UI";
    }
  });

  const autoLabel = document.createElement("label");
  Object.assign(autoLabel.style, { display: "inline-flex", alignItems: "center", gap: "4px", fontSize: "11px", color: "#CBD5E1", cursor: "pointer", marginLeft: "auto" });
  const autoChk = document.createElement("input");
  autoChk.type = "checkbox";
  autoChk.checked = true;
  autoLabel.append(autoChk, document.createTextNode("Tự nộp & Qua bài"));

  async function tryCompleteLessonAndNext() {
    for (let attempt = 0; attempt < 10; attempt++) {
      const btns = [...document.querySelectorAll("button")].filter((b) => !hud.contains(b) && !b.disabled);
      const completeBtn = btns.find((b) => /Hoàn thành bài học|Bài tiếp theo|Tiếp tục học|Học bài tiếp/i.test((b.textContent || "").trim()));
      if (completeBtn) {
        completeBtn.click();
        await sleep(800);
        const nextBtn = [...document.querySelectorAll("button")].find(
          (b) => !hud.contains(b) && !b.disabled && /Bài tiếp theo|Học bài tiếp|Tiếp tục/i.test((b.textContent || "").trim()),
        );
        if (nextBtn) nextBtn.click();
        return true;
      }
      await sleep(350);
    }
    return false;
  }

  async function submitQuizViaWebOrApi(preferWeb = true) {
    submitBtn.disabled = true;
    submitBtn.textContent = "Đang nộp...";
    try {
      if (preferWeb) {
        const webSubmitBtn = [...document.querySelectorAll("button")].find(
          (b) => !hud.contains(b) && !b.disabled && /Nộp đáp án|Nộp bài/i.test((b.textContent || "").trim()),
        );
        if (webSubmitBtn) {
          webSubmitBtn.click();
          setStatus("Đã bấm 'Nộp đáp án' trên web, đang chờ kết quả...", "#38BDF8");
          await sleep(1200);
          return;
        }
      }

      const answers = questions
        .filter((q) => (selectedMap[q.id] || []).length > 0)
        .map((q) => ({ questionId: q.id, selectedOptionIds: selectedMap[q.id] }));

      if (answers.length < questions.length) {
        setStatus(`Mới có ${answers.length}/${questions.length} câu được chọn. Hãy bấm '1. AI Giải & Tick UI' trước.`, "#F59E0B");
        return;
      }

      const res = await apiFetch(`/v1/student/progress/lessons/${lessonId}/quiz`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answers }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.message || `HTTP ${res.status}`);

      const r = json?.data?.result || {};
      const done = Boolean(json?.data?.progress?.components?.quiz?.done);
      lastSubmitResult = r;
      recordAttemptFeedback(r, json?.data?.progress);
      setStatus(
        `Kết quả Quiz: ${r.passed ? "✅ ĐẠT" : "❌ CHƯA ĐẠT"} | Điểm: ${r.score ?? "-"}% (${r.correctCount ?? "-"}/${r.totalCount ?? questions.length}) | quizDone: ${done}`,
        r.passed ? "#22C55E" : "#F59E0B",
      );
      console.log("[Quiz-Helper Submit Result]", json);
      if (r.passed && autoChk.checked) {
        const moved = await tryCompleteLessonAndNext();
        if (!moved) setTimeout(() => location.reload(), 1000);
      }
    } catch (e) {
      setStatus(`Lỗi nộp Quiz: ${e.message}`, "#EF4444");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "2. Nộp Quiz (API)";
    }
  }

  const submitBtn = makeBtn("2. Nộp Quiz (API)", "#16A34A", () => submitQuizViaWebOrApi(false));

  const btnRow = document.createElement("div");
  Object.assign(btnRow.style, { display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" });
  btnRow.append(solveBtn, submitBtn, autoLabel);

  hud.append(header, cfgGrid, infoEl, statusEl, btnRow);
  document.body.appendChild(hud);
  cleanups.push(() => hud.remove());

  renderPreview();
  syncModelSelectUI();
  refreshModelsUI(false);

  window.__lmsQuizHelper = {
    questions,
    getSelected: () => selectedMap,
    stop() {
      cleanups.forEach((fn) => { try { fn(); } catch {} });
      cleanups.length = 0;
      delete window.__lmsQuizHelper;
      console.log("%c[Quiz-Helper] Đã đóng.", "color:#94A3B8");
    },
  };
})();
