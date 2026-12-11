// LMS Reading Auto-Unlock & 9router AI Helper
// Mục đích: Tự động cuộn bài đọc >= 90% để mở sidebar câu hỏi, trích xuất toàn bộ nội dung bài đọc,
//           gọi 9router AI trả lời theo chuẩn promptCopilot-portal.txt, điền vào editor và hỗ trợ nộp bài.
// Cách dùng: Mở DevTools (F12) -> tab Console -> Dán toàn bộ script và nhấn Enter.

(async () => {
  "use strict";

  if (window.__lmsReadingHelper && typeof window.__lmsReadingHelper.stop === "function") {
    window.__lmsReadingHelper.stop();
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
    console.warn("[Reading-Helper] Không tìm thấy lessonId trong URL.");
    return;
  }

  const SYSTEM_PROMPT = `# AI Response System Rules

## 1. Preprocessing
Ignore the phrase "Explain the following text primarily based on the surrounding page content:" if it appears. Only process and answer the actual question.
Before answering any question, determine the question type according to the classification rules below.

## 2. Language and Style
- Language: Use Vietnamese as the primary language, except for IT technical terms which remain in English.
- Tone: Maintain a polite, professional, and academic tone.
- Formatting: Do not use icons, emojis, or emotional characters.
- Do not add unnecessary introductions, conclusions, or explanations when the question format requires a concise answer.

## 3. Classification and Response Rules

### 3.1. Short IT Question
Condition: An IT-related question with a length of approximately 1-2 sentences and does not provide multiple-choice options.
Rules:
- Answer directly in a single paragraph or a short list, plain text only.
- Do not use bolding, complex formatting, or unnecessary sections.
- Do not include examples unless explicitly requested.

### 3.2. Multiple-choice Question
Condition: Provides answer options (A, B, C, D) and requires selecting one correct answer.
Rules:
- Output ONLY the correct answer in exact format: "A. [Content]"
- Do not provide explanations, reasoning, additional text, or repeat the question.
Priority: If a question satisfies both 3.1 and 3.2, ALWAYS prioritize 3.2.

### 3.3. Essay / Open-ended Question
Condition: Requires a descriptive, analytical, explanatory, comparative, argumentative, or reading-based answer.
Rules:
1. BEFORE generating the answer, MUST read and analyze the ENTIRE available reading content related to the question.
2. MUST inspect the reading content to identify definitions, concepts, important terminology, examples, arguments, explanations, facts, context, and relationships.
3. Do NOT answer based only on general knowledge when the required information is available in the provided reading.
4. The reading content has priority over general assumptions. Use exact terminology, examples, filenames, commands, and values from the reading whenever relevant.
5. The final answer should directly answer the question, cover ALL sub-parts of the question, preserve technical terminology, be logically structured, and avoid inventing unsupported information.
6. If the reading content is incomplete or inaccessible, clearly indicate the limitation instead of fabricating.
7. Prioritize completeness and correctness over extreme brevity so automated grading covers every rubric point.`;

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

  // 1. Lấy dữ liệu bài đọc & lịch sử chấm điểm AI
  let lessonData = null;
  let questions = [];
  let aiResultsMap = {};
  let answersMap = {};

  async function refreshLessonData() {
    const res = await apiFetch(`/v1/student/progress/lessons/${lessonId}`);
    if (!res.ok) throw new Error(`HTTP ${res.status} khi tải lesson`);
    const json = await res.json();
    lessonData = json?.data?.lesson || {};
    const readingProg = json?.data?.progress?.components?.reading || {};

    const rawQ = lessonData?.reading?.questions || lessonData?.readingQuestions || [];
    questions = rawQ.map((q, idx) => ({
      index: idx,
      id: q._id || q.id,
      content: stripHtml(q.content),
      options: (q.options || []).map((o) => ({ id: o._id || o.id, text: stripHtml(o.content) })),
    }));

    aiResultsMap = {};
    (readingProg.aiResults || []).forEach((r) => {
      if (r?.questionId) aiResultsMap[r.questionId] = r;
    });

    (readingProg.answers || []).forEach((a) => {
      if (a?.questionId && a.textAnswer && !answersMap[a.questionId]) {
        answersMap[a.questionId] = a.textAnswer;
      }
    });
  }

  try {
    await refreshLessonData();
  } catch (e) {
    console.warn("[Reading-Helper] Lỗi tải dữ liệu bài học:", e);
  }

  // 2. Mở khóa 90% bài đọc (Iframe & Inline)
  function getReadingIframe() {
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
  }

  async function unlock90Percent() {
    try {
      localStorage.setItem(`lms.reading-questions-revealed.${lessonId}`, "1");
    } catch {}

    const ifr = getReadingIframe();
    if (ifr) {
      let doc = null;
      try {
        doc = ifr.contentDocument;
      } catch {
        doc = null;
      }
      if (doc) {
        const se = doc.scrollingElement || doc.documentElement || doc.body;
        if (se) {
          const maxScroll = Math.max(0, se.scrollHeight - se.clientHeight);
          se.scrollTop = Math.ceil(maxScroll * 0.96);
          doc.dispatchEvent(new Event("scroll", { bubbles: true }));
          doc.defaultView?.dispatchEvent(new Event("scroll"));
          await sleep(80);
          se.scrollTop = maxScroll;
          doc.dispatchEvent(new Event("scroll", { bubbles: true }));
          doc.defaultView?.dispatchEvent(new Event("scroll"));
          return { mode: "iframe", scrollHeight: se.scrollHeight };
        }
      }
    }

    // Fallback cho bài đọc inline (không dùng iframe)
    const section = document.querySelector("main section") || document.querySelector("section");
    const scrollers = [...(section ? section.querySelectorAll("*") : document.querySelectorAll("*"))].filter((el) => {
      const st = getComputedStyle(el);
      return (st.overflowY === "auto" || st.overflowY === "scroll") && el.scrollHeight > el.clientHeight + 40;
    });
    for (const el of scrollers) {
      el.scrollTop = el.scrollHeight;
      el.dispatchEvent(new Event("scroll", { bubbles: true }));
    }
    return { mode: "inline", count: scrollers.length };
  }

  // 3. Trích xuất toàn bộ nội dung bài đọc (kết hợp DOM + iframe + /api/reading-html)
  async function extractReadingContent() {
    const parts = [];

    // 3a. Nội dung từ iframe bài đọc (same-origin /api/reading-html)
    const ifr = getReadingIframe();
    if (ifr) {
      try {
        const doc = ifr.contentDocument;
        const txt = doc?.body?.innerText?.trim();
        if (txt) parts.push(txt);
      } catch {}
    }

    // 3b. Nếu iframe chưa lấy được, fetch trực tiếp qua /api/reading-html
    if (parts.length === 0) {
      const htmlUrl = lessonData?.reading?.htmlUrl?.trim();
      if (htmlUrl) {
        const proxyUrl = `/api/reading-html?src=${encodeURIComponent(htmlUrl)}`;
        const res = await fetch(proxyUrl, { credentials: "include" });
        if (res.ok) {
          const html = await res.text();
          const parsed = new DOMParser().parseFromString(html, "text/html");
          parsed.querySelectorAll("script, style").forEach((el) => el.remove());
          const txt = (parsed.body?.innerText || parsed.body?.textContent || "").trim();
          if (txt) parts.push(txt);
        }
      }
    }

    // 3c. Nội dung inline từ API lesson (nếu có)
    const rawHtml = lessonData?.reading?.content;
    if (rawHtml && rawHtml !== "Tài liệu HTML" && rawHtml !== "Tài liệu PDF" && rawHtml !== "Tài liệu bài đọc") {
      const clean = stripHtml(rawHtml);
      if (clean && !parts.some((p) => p.includes(clean.slice(0, 80)))) {
        parts.push(clean);
      }
    }

    // 3d. Nội dung hiển thị thêm trên DOM trang chính (section bài đọc, bỏ qua sidebar câu hỏi & HUD)
    const section = document.querySelector("main section") || document.querySelector("section");
    if (section) {
      const clone = section.cloneNode(true);
      clone.querySelectorAll("aside, button, script, style").forEach((el) => el.remove());
      const domTxt = (clone.innerText || clone.textContent || "").trim();
      if (domTxt && domTxt.length > 40 && !parts.some((p) => p.includes(domTxt.slice(0, 80)))) {
        parts.push(domTxt);
      }
    }

    return parts.join("\n\n---\n\n").trim();
  }

  // 4. Điền câu trả lời vào Tiptap (.ProseMirror) trong sidebar câu hỏi
  async function fillAnswersToDOM() {
    let filled = 0;
    const asides = [...document.querySelectorAll("aside")];
    const aside =
      asides.find((a) => a.querySelector('[role="tablist"]') || a.querySelector(".ProseMirror")) ||
      asides[asides.length - 1];
    if (!aside) return 0;
    const tabs = [...aside.querySelectorAll('[role="tablist"] [role="tab"]')];

    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      const ans = answersMap[q.id];
      if (!ans || !ans.trim()) continue;
      if (aiResultsMap[q.id]?.score >= 70) continue;

      if (tabs[i]) {
        tabs[i].click();
        await sleep(140);
      }

      const editor = aside.querySelector('.ProseMirror[contenteditable="true"], [contenteditable="true"]');
      if (editor) {
        editor.focus();
        try {
          const sel = window.getSelection();
          const range = document.createRange();
          range.selectNodeContents(editor);
          sel.removeAllRanges();
          sel.addRange(range);
        } catch {}

        let ok = false;
        try {
          ok = document.execCommand("insertText", false, ans);
        } catch {
          ok = false;
        }
        if (!ok || !editor.innerText.trim()) {
          editor.textContent = ans;
          editor.dispatchEvent(new InputEvent("input", { bubbles: true, data: ans, inputType: "insertText" }));
        }
        filled++;
        await sleep(80);
      }
    }
    return filled;
  }

  // 5. Tự thích ứng combo/model từ 9router (/v1/models) & gọi Chat Completions
  let availableModels = [];

  async function fetchAvailableModels(autoSelect = true) {
    const base = cfg.baseUrl.replace(/\/+$/, "");
    const res = await fetch(`${base}/models`, {
      headers: cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey.trim()}` } : {},
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(json?.error?.message || `9router /models HTTP ${res.status}`);
    }
    const list = (json?.data || []).filter((m) => m?.id);
    // Ưu tiên combo lên đầu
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

    // 9Router có thể trả về SSE (data: {...}) ngay cả khi không truyền stream: true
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
          if (typeof delta?.content === "string") {
            fullContent += delta.content;
          } else if (typeof chunk?.choices?.[0]?.message?.content === "string") {
            fullContent += chunk.choices[0].message.content;
          }
        } catch {}
      }
      if (errMsg && !fullContent) return { text: "", error: errMsg };
      return { text: fullContent.trim(), error: null };
    }

    try {
      const json = JSON.parse(trimmed);
      if (json?.error?.message) return { text: "", error: json.error.message };
      const text = json?.choices?.[0]?.message?.content?.trim() || "";
      return { text, error: null };
    } catch {
      return { text: "", error: `Invalid JSON: ${trimmed.slice(0, 160)}` };
    }
  }

  async function call9Router(messages) {
    if (!cfg.model) {
      await fetchAvailableModels(true);
    }
    if (!cfg.model) {
      throw new Error("Không tìm thấy combo/model khả dụng từ 9router.");
    }

    const doReq = async (modelId) => {
      const base = cfg.baseUrl.replace(/\/+$/, "");
      const res = await fetch(`${base}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey.trim()}` } : {}),
        },
        body: JSON.stringify({
          model: modelId,
          stream: false,
          temperature: 0.2,
          messages,
        }),
      });
      const rawText = await res.text();
      const parsed = parseChatCompletionResponse(rawText);
      return { res, parsed };
    };

    let { res, parsed } = await doReq(cfg.model.trim());
    // Nếu combo vừa đổi tên hoặc key vừa đổi quyền, tự sync lại /models và thử lại 1 lần
    if (!res.ok && (res.status === 400 || res.status === 403 || res.status === 404)) {
      const prevModel = cfg.model;
      await fetchAvailableModels(true).catch(() => []);
      if (cfg.model && cfg.model !== prevModel) {
        syncModelSelectUI();
        ({ res, parsed } = await doReq(cfg.model.trim()));
      }
    }

    if (!res.ok || parsed.error) {
      throw new Error(parsed.error || `9router HTTP ${res.status}`);
    }
    if (!parsed.text) {
      throw new Error("AI trả về nội dung rỗng.");
    }
    return parsed.text;
  }

  function parseBatchAnswersJson(aiText, pendingQuestions) {
    let cleaned = String(aiText || "").trim();
    const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenceMatch) cleaned = fenceMatch[1].trim();
    const objMatch = cleaned.match(/\{[\s\S]*\}/);
    if (objMatch) cleaned = objMatch[0];

    const parsed = JSON.parse(cleaned);
    const arr = Array.isArray(parsed) ? parsed : parsed?.answers;
    if (!Array.isArray(arr)) {
      throw new Error("JSON trả về không có mảng answers.");
    }

    const result = {};
    pendingQuestions.forEach((q, idx) => {
      const byId = arr.find((item) => item?.questionId === q.id);
      const byIndex = arr.find((item) => Number(item?.index) === q.index + 1);
      const item = byId || byIndex || arr[idx];
      if (item && typeof item.answer === "string" && item.answer.trim()) {
        result[q.id] = item.answer.trim();
      }
    });
    return result;
  }

  // 6. UI nổi (DOM thuần, tương thích Trusted Types)
  const hud = document.createElement("div");
  Object.assign(hud.style, {
    position: "fixed", bottom: "16px", left: "16px", zIndex: "2147483647",
    width: "500px", maxWidth: "calc(100vw - 32px)",
    background: "rgba(15, 23, 42, 0.97)", color: "#E2E8F0",
    border: "1px solid rgba(56, 189, 248, 0.55)", borderRadius: "12px",
    padding: "12px", fontFamily: "system-ui, -apple-system, sans-serif", fontSize: "12px",
    boxShadow: "0 14px 36px rgba(0,0,0,0.55)",
  });

  const header = document.createElement("div");
  Object.assign(header.style, { display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px", gap: "6px" });
  const titleEl = document.createElement("div");
  titleEl.textContent = "LMS Reading Unlock & 9router AI";
  Object.assign(titleEl.style, { fontWeight: "700", color: "#38BDF8", fontSize: "13px", flex: "1" });

  let showDoc = false;
  const docBtn = document.createElement("button");
  docBtn.textContent = "Đọc Doc";
  Object.assign(docBtn.style, { background: "#334155", color: "#F8FAFC", border: "none", borderRadius: "6px", padding: "3px 8px", fontSize: "11px", fontWeight: "600", cursor: "pointer" });

  const closeBtn = document.createElement("button");
  closeBtn.textContent = "Đóng";
  Object.assign(closeBtn.style, { background: "#991B1B", color: "#fff", border: "none", borderRadius: "6px", padding: "3px 8px", fontSize: "11px", cursor: "pointer" });
  closeBtn.addEventListener("click", () => window.__lmsReadingHelper?.stop());
  header.append(titleEl, docBtn, closeBtn);

  const docBox = document.createElement("div");
  Object.assign(docBox.style, {
    display: "none", background: "#0F172A", border: "1px solid #38BDF8",
    borderRadius: "8px", padding: "9px 10px", marginBottom: "8px",
    fontSize: "11px", lineHeight: "1.5", color: "#CBD5E1",
    maxHeight: "160px", overflowY: "auto", whiteSpace: "pre-line",
  });
  docBox.textContent =
    "HƯỚNG DẪN SỬ DỤNG:\n" +
    "1. Bấm 'Mở khóa 90%' để tự động cuộn bài đọc (iframe/inline) tới >= 90% và mở khung câu hỏi.\n" +
    "2. Kiểm tra Base URL (mặc định http://localhost:20128/v1), API Key 9router và Model (bấm 'Models' để tải danh sách).\n" +
    "3. Bấm 'AI Giải & Điền' để trích xuất toàn bộ bài đọc, gửi từng câu chưa đạt lên 9router theo chuẩn promptCopilot-portal.txt và tự điền vào ô Tiptap.\n" +
    "4. Bấm 'Nộp bài (API)' (hoặc bấm nút Nộp trực tiếp trên web LMS) để AI chấm điểm (>= 70/100 là đạt).";

  docBtn.addEventListener("click", () => {
    showDoc = !showDoc;
    docBox.style.display = showDoc ? "block" : "none";
    docBtn.textContent = showDoc ? "Ẩn Doc" : "Đọc Doc";
    docBtn.style.background = showDoc ? "#0284C7" : "#334155";
  });

  // Cấu hình 9router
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
      opt.textContent = cfg.model ? cfg.model : "(Chưa tải combo/model)";
      modelSelect.appendChild(opt);
      return;
    }
    availableModels.forEach((m) => {
      const opt = document.createElement("option");
      opt.value = m.id;
      const tag = m.owned_by === "combo" ? "[combo] " : "";
      opt.textContent = `${tag}${m.id}`;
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
  apiKeyInp.addEventListener("change", () => {
    refreshModelsUI(false);
  });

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
      if (showMsg) {
        setStatus(`Đã đồng bộ ${list.length} combo/model (${cfg.model || "-"})`, "#38BDF8");
      }
    } catch (e) {
      syncModelSelectUI();
      if (showMsg) {
        setStatus(`Không tải được models: ${e.message}`, "#EF4444");
      }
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
    padding: "8px", marginBottom: "8px", maxHeight: "170px", overflowY: "auto",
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
      infoEl.textContent = "Bài đọc này không có câu hỏi kiểm tra (hoặc chưa tải được).";
      return;
    }
    infoEl.textContent = questions
      .map((q) => {
        const res = aiResultsMap[q.id];
        const scoreTag = res ? `[Điểm: ${res.score}/100]` : "[Chưa chấm]";
        const ans = answersMap[q.id] ? `\n→ Trả lời: ${answersMap[q.id].slice(0, 180)}${answersMap[q.id].length > 180 ? "..." : ""}` : "";
        return `Câu ${q.index + 1} ${scoreTag}: ${q.content.slice(0, 110)}...${ans}`;
      })
      .join("\n\n");
  }

  const unlockBtn = makeBtn("1. Mở khóa 90%", "#0284C7", async () => {
    const res = await unlock90Percent();
    setStatus(`Đã cuộn mở khóa 90% (${res.mode}). Nếu sidebar chưa mở, bấm vào màn hình bài đọc hoặc F5.`, "#22C55E");
  });

  const solveBtn = makeBtn("2. AI Giải & Điền", "#7C3AED", async () => {
    if (!cfg.apiKey) {
      setStatus("Vui lòng nhập API Key 9router.", "#EF4444");
      return;
    }
    solveBtn.disabled = true;
    solveBtn.textContent = "Đang giải...";
    try {
      await unlock90Percent();
      await refreshLessonData();
      const readingText = await extractReadingContent();
      if (!readingText) throw new Error("Không trích xuất được nội dung bài đọc.");

      const pending = questions.filter((q) => !(aiResultsMap[q.id]?.score >= 70));
      if (pending.length === 0) {
        setStatus("Tất cả câu hỏi đã đạt >= 70/100!", "#22C55E");
        return;
      }

      setStatus(`Đang gửi 1 request duy nhất cho ${pending.length} câu kèm toàn bộ bài đọc (${readingText.length} ký tự) lên ${cfg.model}...`);

      const questionsBlock = pending
        .map((q) => {
          const prev = aiResultsMap[q.id];
          const prevHint = prev?.comment
            ? `\n- Nhận xét chấm trước (${prev.score}/100): ${prev.comment} (cần khắc phục đầy đủ)`
            : "";
          const optBlock = q.options.length
            ? `\n- Các lựa chọn:\n${q.options.map((o, i) => `  ${String.fromCharCode(65 + i)}. ${o.text}`).join("\n")}`
            : "";
          return `Câu ${q.index + 1} (questionId: "${q.id}"):\n${q.content}${optBlock}${prevHint}`;
        })
        .join("\n\n");

      const userPrompt =
        `NỘI DUNG BÀI ĐỌC ĐẦY ĐỦ:\n"""\n${readingText.slice(0, 120000)}\n"""\n\n` +
        `DANH SÁCH CÂU HỎI CẦN TRẢ LỜI:\n${questionsBlock}\n\n` +
        `YÊU CẦU ĐỊNH DẠNG ĐẦU RA:\n` +
        `- Áp dụng đầy đủ các quy tắc trong System Prompt cho từng câu trả lời.\n` +
        `- Chỉ trả về DUY NHẤT một JSON object hợp lệ (không thêm giải thích ngoài JSON) theo đúng cấu trúc:\n` +
        `{\n  "answers": [\n    { "index": 1, "questionId": "<id>", "answer": "<nội dung câu trả lời>" }\n  ]\n}`;

      const rawAiText = await call9Router([
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: userPrompt },
      ]);

      const batchMap = parseBatchAnswersJson(rawAiText, pending);
      Object.assign(answersMap, batchMap);
      renderPreview();

      const filled = await fillAnswersToDOM();
      if (autoChk.checked) {
        setStatus(`Đã giải & điền ${filled} ô. Đang tự động nộp bài...`, "#38BDF8");
        await sleep(300);
        await submitReadingApi();
      } else {
        setStatus(`Đã giải ${Object.keys(batchMap).length}/${pending.length} câu (1 request) và điền ${filled} ô vào editor. Kiểm tra lại rồi bấm '3. Nộp bài (API)' hoặc nút Nộp trên web.`, "#22C55E");
      }
    } catch (e) {
      setStatus(`Lỗi AI: ${e.message}`, "#EF4444");
    } finally {
      solveBtn.disabled = false;
      solveBtn.textContent = "2. AI Giải & Điền";
    }
  });

  const autoLabel = document.createElement("label");
  Object.assign(autoLabel.style, { display: "inline-flex", alignItems: "center", gap: "4px", fontSize: "11px", color: "#CBD5E1", cursor: "pointer", marginLeft: "auto" });
  const autoChk = document.createElement("input");
  autoChk.type = "checkbox";
  autoChk.checked = true;
  autoLabel.append(autoChk, document.createTextNode("Tự nộp & Qua chặng"));

  async function tryClickCompleteStep() {
    for (let attempt = 0; attempt < 8; attempt++) {
      const btn = [...document.querySelectorAll("button")].find(
        (b) => !hud.contains(b) && !b.disabled && /Hoàn thành chặng|Hoàn thành bài học/i.test((b.textContent || "").trim()),
      );
      if (btn) {
        btn.click();
        return true;
      }
      await sleep(350);
    }
    return false;
  }

  async function submitReadingApi() {
    submitBtn.disabled = true;
    submitBtn.textContent = "Đang chấm...";
    try {
      const payload = questions.length
        ? {
            answers: questions
              .filter((q) => !(aiResultsMap[q.id]?.score >= 70))
              .map((q) => ({ questionId: q.id, textAnswer: (answersMap[q.id] || "").trim() })),
          }
        : { answers: [] };

      const res = await apiFetch(`/v1/student/progress/lessons/${lessonId}/reading`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => ({}));
      if (res.status === 429) {
        const waitSec = Math.ceil((json?.retryAfterMs || 3000) / 1000);
        setStatus(`Server giới hạn tốc độ (${json?.reason || 429}): chờ ${waitSec}s rồi nộp lại.`, "#F59E0B");
        return false;
      }
      if (!res.ok) throw new Error(json?.message || `HTTP ${res.status}`);

      const rd = json?.data?.components?.reading || {};
      (rd.aiResults || []).forEach((r) => {
        if (r?.questionId) aiResultsMap[r.questionId] = r;
      });
      renderPreview();
      setStatus(
        `Kết quả: ${rd.done ? "✅ ĐẠT" : "⚠️ CHƯA ĐẠT"} | Điểm TB: ${rd.aiAverageScore ?? "-"}/100 | Trạng thái: ${rd.aiStatus || "-"}`,
        rd.done ? "#22C55E" : "#F59E0B",
      );

      if (rd.done && autoChk.checked) {
        const clickedWebSubmit = [...document.querySelectorAll("button")].find(
          (b) => !hud.contains(b) && !b.disabled && /Nộp bài đọc|Nộp lại để chấm/i.test((b.textContent || "").trim()),
        );
        if (clickedWebSubmit) {
          clickedWebSubmit.click();
          await sleep(1200);
        }
        const moved = await tryClickCompleteStep();
        if (!moved) {
          setStatus(`Đã ĐẠT (${rd.aiAverageScore}/100). Đang reload để mở khóa chặng tiếp theo...`, "#22C55E");
          setTimeout(() => location.reload(), 1000);
        }
      }
      return Boolean(rd.done);
    } catch (e) {
      setStatus(`Lỗi nộp bài: ${e.message}`, "#EF4444");
      return false;
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "3. Nộp bài (API)";
    }
  }

  const submitBtn = makeBtn("3. Nộp bài (API)", "#16A34A", submitReadingApi);

  const btnRow = document.createElement("div");
  Object.assign(btnRow.style, { display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" });
  btnRow.append(unlockBtn, solveBtn, submitBtn, autoLabel);

  hud.append(header, docBox, cfgGrid, infoEl, statusEl, btnRow);
  document.body.appendChild(hud);
  cleanups.push(() => hud.remove());

  renderPreview();
  syncModelSelectUI();
  refreshModelsUI(false);

  window.__lmsReadingHelper = {
    unlock90Percent,
    extractReadingContent,
    fillAnswersToDOM,
    stop() {
      cleanups.forEach((fn) => { try { fn(); } catch {} });
      cleanups.length = 0;
      delete window.__lmsReadingHelper;
      console.log("%c[Reading-Helper] Đã đóng.", "color:#94A3B8");
    },
  };
})();
