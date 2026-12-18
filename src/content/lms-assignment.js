(function () {
  "use strict";

  const root = (window.__LMS_BD__ = window.__LMS_BD__ || {});
  if (root.__assignmentLoaded) return;
  root.__assignmentLoaded = true;

  let scanRunning = false;
  let scanStopRequested = false;

  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "SVG", "PATH", "BUTTON", "INPUT", "TEXTAREA", "SELECT"]);
  const SUBMISSION_CUTOFF_RE =
    /^(?:Link bài làm để nộp|Hoặc tải file lên Google Drive|Nộp bài tập|Lịch sử nộp bài|1\s+Làm bài trên máy)/i;
  const BACK_BTN_RE = /Danh sách BTVN|Danh sách bài tập|Quay lại danh sách/i;

  function emitProgress(payload) {
    try {
      window.postMessage({ source: "LMS_BD_ASSIGNMENT_PROGRESS", ...payload }, "*");
    } catch {}
  }

  function sanitizeFilenamePart(str, maxLen = 64) {
    return String(str || "")
      .replace(/đ/g, "d")
      .replace(/Đ/g, "D")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^A-Za-z0-9-]+/g, "_")
      .replace(/_+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, maxLen);
  }

  function isHiddenOrExtUi(el) {
    if (!el || el.nodeType !== 1) return false;
    if (
      el.id === "lms-breakdown-inspector-host" ||
      el.id === "lms-breakdown-pinned-host" ||
      el.id === "lms-breakdown-status-pill"
    ) {
      return true;
    }
    if (el.hasAttribute("hidden") || el.getAttribute("aria-hidden") === "true") return true;
    try {
      const st = getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden") return true;
    } catch {}
    return false;
  }

  function findBackToListButton() {
    const candidates = document.querySelectorAll("button, a, [role='button']");
    for (const el of candidates) {
      if (el.closest("#lms-breakdown-inspector-host, #lms-breakdown-pinned-host")) continue;
      if (isHiddenOrExtUi(el)) continue;
      const txt = root.norm(el.textContent);
      if (txt && txt.length <= 60 && BACK_BTN_RE.test(txt)) {
        return el;
      }
    }
    return null;
  }

  function findPromptHeading() {
    const candidates = document.querySelectorAll("h1, h2, h3, h4, h5, h6, div, span, p, strong");
    for (const el of candidates) {
      if (el.closest("#lms-breakdown-inspector-host, #lms-breakdown-pinned-host")) continue;
      if (el.children.length > 2) continue;
      const txt = root.norm(el.textContent);
      if (/^Đề bài\s*\/\s*Yêu cầu$/i.test(txt) || /^Đề bài$/i.test(txt)) {
        return el;
      }
    }
    return null;
  }

  function findCourseContext() {
    let courseName = "";
    let sessionNumber = "";
    let sessionLabel = "";

    // 1. Check the purple header breadcrumb line: "<Course> · Buổi <N> · Bài tập về nhà (BTVN)"
    const headerNodes = document.querySelectorAll("div, p, span");
    for (let i = 0; i < headerNodes.length && i < 300; i++) {
      const el = headerNodes[i];
      if (el.closest("#lms-breakdown-inspector-host, #lms-breakdown-pinned-host")) continue;
      if (el.children.length > 3) continue;
      const txt = root.norm(el.textContent);
      if (!txt || txt.length > 160) continue;

      const crumbMatch = txt.match(/^(.+?)\s*·\s*(Buổi\s*\d+|Session\s*\d+)\s*·\s*Bài tập/i);
      if (crumbMatch) {
        courseName = crumbMatch[1].trim();
        sessionNumber = crumbMatch[2].trim();
        break;
      }
    }

    // 2. Fallback for courseName from sidebar (element right after "ADV-k24 · 25 buổi")
    if (!courseName) {
      const sideNodes = document.querySelectorAll("aside div, aside h1, aside h2, aside h3, div, h1, h2, h3");
      for (let i = 0; i < sideNodes.length && i < 200; i++) {
        const el = sideNodes[i];
        if (el.closest("#lms-breakdown-inspector-host, #lms-breakdown-pinned-host")) continue;
        if (el.children.length > 2) continue;
        const txt = root.norm(el.textContent);
        if (/\d+\s*buổi/i.test(txt) && txt.length < 60) {
          const next = el.nextElementSibling;
          const nextTxt = root.norm(next?.textContent);
          if (nextTxt && nextTxt.length >= 4 && nextTxt.length <= 120) {
            courseName = nextTxt;
            break;
          }
        }
      }
    }

    // 3. Find full session title like "Buổi 1: Session 01: Nhập môn AI-Driven"
    const allNodes = document.querySelectorAll("div, span, button, a, p, h2, h3");
    for (let i = 0; i < allNodes.length && i < 400; i++) {
      const el = allNodes[i];
      if (el.closest("#lms-breakdown-inspector-host, #lms-breakdown-pinned-host")) continue;
      if (el.children.length > 3) continue;
      const txt = root.norm(el.textContent);
      if (!txt || txt.length > 140) continue;

      if (sessionNumber) {
        const escaped = sessionNumber.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const fullRe = new RegExp(`^${escaped}\\s*:\\s*.+`, "i");
        if (fullRe.test(txt)) {
          sessionLabel = txt;
          break;
        }
      } else if (/^Buổi\s*\d+\s*:\s*Session\s*\d+/i.test(txt)) {
        sessionLabel = txt;
        break;
      }
    }

    if (!sessionLabel && sessionNumber) {
      sessionLabel = sessionNumber;
    }
    if (!sessionLabel) {
      const meta = root.extractLessonMetaFromDom?.();
      if (meta?.sessionLabel) sessionLabel = meta.sessionLabel;
    }

    return { courseName, sessionNumber, sessionLabel };
  }

  function extractDetailTitle(detailRoot, promptHeading) {
    // 1. Prefer the assignment title positioned above "Đề bài / Yêu cầu" and matching code prefix (e.g. S01-N2 ...)
    const allEls = [...detailRoot.querySelectorAll("h1, h2, h3, h4, div, p, span")];
    const promptIdx = promptHeading ? allEls.indexOf(promptHeading) : allEls.length;
    const beforePrompt = promptIdx > 0 ? allEls.slice(0, promptIdx) : allEls;

    for (const el of beforePrompt) {
      if (el.children.length > 3) continue;
      const txt = root.norm(el.textContent);
      if (!txt || txt.length > 180) continue;
      if (/^[A-Z]\d+-[A-Z]\d+\s+.+/i.test(txt)) {
        return txt;
      }
    }

    // 2. Fallback: look for the element right above "Hạn nộp:" inside detailRoot (before promptHeading)
    for (const el of beforePrompt) {
      if (el.children.length > 3) continue;
      const txt = root.norm(el.textContent);
      if (/^Hạn nộp:/i.test(txt)) {
        const prev = el.previousElementSibling;
        const prevTxt = root.norm(prev?.textContent);
        if (prevTxt && prevTxt.length >= 4 && prevTxt.length <= 180 && !BACK_BTN_RE.test(prevTxt)) {
          return prevTxt;
        }
      }
    }

    // 3. Last fallback: heading before promptHeading
    for (const el of beforePrompt) {
      if (!/^H[1-4]$/.test(el.tagName)) continue;
      const txt = root.norm(el.textContent);
      if (!txt || txt.length > 180) continue;
      if (/^(Bài tập về nhà|BUỔI\s*\d+|Đề bài|HƯỚNG DẪN|Quy định chung|Lịch sử nộp bài)/i.test(txt)) continue;
      if (SUBMISSION_CUTOFF_RE.test(txt)) continue;
      return txt;
    }

    return "Bai_tap";
  }

  function extractDetailMeta(detailRoot, titleText) {
    const fullText = detailRoot.innerText || "";
    const meta = [];

    const dueMatch = fullText.match(/Hạn nộp:\s*([^\n]+)/i);
    if (dueMatch) meta.push({ label: "Hạn nộp", value: root.norm(dueMatch[1].replace(/Sắp hết hạn.*/i, "")) });

    const estMatch = fullText.match(/Ước tính:\s*([^\n]+)/i);
    if (estMatch) meta.push({ label: "Ước tính", value: root.norm(estMatch[1]) });

    for (const diff of ["Cơ bản", "Dễ", "Trung bình", "Khó", "Nâng cao"]) {
      const re = new RegExp(`(?:^|\\n)\\s*${diff}\\s*(?:\\n|$)`, "i");
      if (re.test(fullText) && !titleText.includes(diff)) {
        meta.push({ label: "Độ khó", value: diff });
        break;
      }
    }

    return meta;
  }

  function inlineChildrenToMd(node, ctx) {
    let out = "";
    for (const child of node.childNodes) {
      out += nodeToMd(child, ctx);
    }
    return out;
  }

  function tableToMd(tableEl, ctx) {
    const rows = [...tableEl.querySelectorAll("tr")];
    if (rows.length === 0) return "";
    const matrix = rows.map((tr) =>
      [...tr.children].map((cell) => root.norm(inlineChildrenToMd(cell, { ...ctx, inline: true })).replace(/\|/g, "\\|")),
    );
    const colCount = Math.max(...matrix.map((r) => r.length), 1);
    const padRow = (r) => {
      const copy = [...r];
      while (copy.length < colCount) copy.push("");
      return `| ${copy.join(" | ")} |`;
    };
    const lines = [padRow(matrix[0]), `| ${Array(colCount).fill("---").join(" | ")} |`];
    for (let i = 1; i < matrix.length; i++) {
      lines.push(padRow(matrix[i]));
    }
    return `\n\n${lines.join("\n")}\n\n`;
  }

  function listToMd(listEl, ordered, ctx) {
    const depth = ctx.listDepth || 0;
    const indent = "  ".repeat(depth);
    let idx = Number(listEl.getAttribute("start") || 1);
    const lines = [];

    for (const child of listEl.children) {
      if (child.tagName !== "LI") continue;
      const prefix = ordered ? `${idx++}. ` : "- ";
      let itemText = "";
      const nestedBlocks = [];

      for (const sub of child.childNodes) {
        if (sub.nodeType === 1 && (sub.tagName === "UL" || sub.tagName === "OL")) {
          nestedBlocks.push(listToMd(sub, sub.tagName === "OL", { ...ctx, listDepth: depth + 1 }));
        } else {
          itemText += nodeToMd(sub, { ...ctx, listDepth: depth + 1, inListItem: true });
        }
      }

      const cleaned = itemText.replace(/\n{2,}/g, "\n").trim();
      lines.push(`${indent}${prefix}${cleaned}`);
      for (const nb of nestedBlocks) {
        if (nb.trim()) lines.push(nb.replace(/^\n+|\n+$/g, ""));
      }
    }

    const joined = lines.join("\n");
    return depth === 0 ? `\n\n${joined}\n\n` : `\n${joined}\n`;
  }

  function nodeToMd(node, ctx = {}) {
    if (!node) return "";
    if (node.nodeType === 3) {
      const raw = node.nodeValue || "";
      if (ctx.inPre) return raw;
      return raw.replace(/\s+/g, " ");
    }
    if (node.nodeType !== 1) return "";

    const tag = node.tagName.toUpperCase();
    if (SKIP_TAGS.has(tag) || isHiddenOrExtUi(node)) return "";

    const directText = root.norm(node.textContent);
    if (SUBMISSION_CUTOFF_RE.test(directText) && node.querySelectorAll("*").length < 25) {
      return "";
    }

    if (tag === "BR") return "\n";
    if (tag === "HR") return "\n\n---\n\n";

    if (tag === "PRE") {
      const codeEl = node.querySelector("code");
      const cls = (codeEl || node).className || "";
      const langMatch = String(cls).match(/language-([a-z0-9_-]+)/i);
      const lang = langMatch ? langMatch[1] : "";
      const codeText = (codeEl ? codeEl.textContent : node.textContent) || "";
      return `\n\n\`\`\`${lang}\n${codeText.replace(/^\n+|\n+$/g, "")}\n\`\`\`\n\n`;
    }

    if (tag === "CODE") {
      const txt = (node.textContent || "").trim();
      if (!txt) return "";
      if (txt.includes("\n")) {
        return `\n\n\`\`\`\n${txt}\n\`\`\`\n\n`;
      }
      const tick = txt.includes("`") ? "``" : "`";
      return `${tick}${txt}${tick}`;
    }

    if (/^H[1-6]$/.test(tag)) {
      const level = Math.min(6, Math.max(2, Number(tag[1]) + 1));
      const txt = root.norm(inlineChildrenToMd(node, { ...ctx, inline: true }));
      return txt ? `\n\n${"#".repeat(level)} ${txt}\n\n` : "";
    }

    if (tag === "STRONG" || tag === "B") {
      const inner = inlineChildrenToMd(node, ctx).trim();
      return inner ? `**${inner}**` : "";
    }

    if (tag === "EM" || tag === "I") {
      const inner = inlineChildrenToMd(node, ctx).trim();
      return inner ? `*${inner}*` : "";
    }

    if (tag === "DEL" || tag === "S") {
      const inner = inlineChildrenToMd(node, ctx).trim();
      return inner ? `~~${inner}~~` : "";
    }

    if (tag === "A") {
      const href = node.getAttribute("href") || "";
      const inner = root.norm(inlineChildrenToMd(node, { ...ctx, inline: true }));
      if (!href || href.startsWith("javascript:")) return inner;
      return `[${inner || href}](${href})`;
    }

    if (tag === "IMG") {
      const src = node.getAttribute("src") || "";
      const alt = node.getAttribute("alt") || "image";
      return src ? `![${alt}](${src})` : "";
    }

    if (tag === "UL") return listToMd(node, false, ctx);
    if (tag === "OL") return listToMd(node, true, ctx);

    if (tag === "BLOCKQUOTE") {
      const inner = inlineChildrenToMd(node, ctx).trim();
      if (!inner) return "";
      const quoted = inner
        .split(/\n/)
        .map((l) => `> ${l}`)
        .join("\n");
      return `\n\n${quoted}\n\n`;
    }

    if (tag === "TABLE") return tableToMd(node, ctx);

    const isBlock = tag === "P" || tag === "DIV" || tag === "SECTION" || tag === "ARTICLE";
    const inner = inlineChildrenToMd(node, ctx);
    if (!inner.trim()) return "";
    if (isBlock && !ctx.inListItem) {
      return `\n\n${inner.trim()}\n\n`;
    }
    return inner;
  }

  function findDetailRoot(backBtn, promptHeading) {
    let cur = (promptHeading || backBtn).parentElement;
    while (cur && cur !== document.body) {
      if (cur.contains(backBtn) && (!promptHeading || cur.contains(promptHeading))) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return document.querySelector("main") || document.body;
  }

  function extractSectionCardMarkdown(headingEl, fallbackTitle) {
    if (!headingEl) return "";
    let cur = headingEl.parentElement;
    for (let i = 0; i < 5 && cur; i++) {
      const txt = root.norm(cur.textContent);
      if (/Link bài làm để nộp|Nộp bài tập/i.test(txt) || BACK_BTN_RE.test(txt)) {
        break;
      }
      if (txt.length > root.norm(headingEl.textContent).length + 20) {
        const clone = cur.cloneNode(true);
        const headingTxt = root.norm(headingEl.textContent);
        for (const el of clone.querySelectorAll("h1, h2, h3, h4, h5, h6, div, span, p, strong")) {
          if (el.children.length <= 2 && root.norm(el.textContent) === headingTxt) {
            el.remove();
            break;
          }
        }
        for (const el of [...clone.querySelectorAll("*")]) {
          const t = root.norm(el.textContent);
          if (SUBMISSION_CUTOFF_RE.test(t) && el.querySelectorAll("*").length < 30) {
            el.remove();
          }
        }
        const md = nodeToMd(clone, {})
          .replace(/[ \t]+\n/g, "\n")
          .replace(/\n{3,}/g, "\n\n")
          .trim();
        if (md) return md;
      }
      cur = cur.parentElement;
    }
    return fallbackTitle ? "" : "";
  }

  function findGuideHeading(detailRoot) {
    const candidates = detailRoot.querySelectorAll("h1, h2, h3, h4, h5, h6, div, span, p, strong");
    for (const el of candidates) {
      if (el.children.length > 2) continue;
      const txt = root.norm(el.textContent);
      if (/^HƯỚNG DẪN$/i.test(txt) || /^Quy định chung$/i.test(txt)) {
        return el;
      }
    }
    return null;
  }

  function extractFullDetailBodyMarkdown(detailRoot, promptHeading, titleText) {
    const promptMd = extractSectionCardMarkdown(promptHeading, "Đề bài / Yêu cầu");
    const guideHeading = findGuideHeading(detailRoot);
    let guideMd = "";
    if (guideHeading && (!promptHeading || !promptHeading.parentElement?.contains(guideHeading))) {
      guideMd = extractSectionCardMarkdown(guideHeading, "Hướng dẫn");
    }

    if (promptMd && guideMd && !promptMd.includes(guideMd.slice(0, 60))) {
      return { promptMd, guideMd };
    }

    // Fallback: clone detailRoot and strip header + submission form so nothing is missed
    if (promptMd && !guideHeading) {
      return { promptMd, guideMd: "" };
    }

    const clone = detailRoot.cloneNode(true);
    for (const el of [...clone.querySelectorAll("*")]) {
      const t = root.norm(el.textContent);
      if (!t) continue;
      if (BACK_BTN_RE.test(t) && el.querySelectorAll("*").length < 8) {
        el.remove();
        continue;
      }
      if (t === titleText && el.querySelectorAll("*").length < 5) {
        el.remove();
        continue;
      }
      if (/^Hạn nộp:/i.test(t) && el.querySelectorAll("*").length < 15) {
        el.remove();
        continue;
      }
      if (SUBMISSION_CUTOFF_RE.test(t) && el.querySelectorAll("*").length < 40) {
        el.remove();
      }
    }

    const fullMd = nodeToMd(clone, {})
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();

    return {
      promptMd: promptMd || fullMd,
      guideMd: guideMd || "",
    };
  }

  function extractCurrentAssignmentFromDom() {
    const backBtn = findBackToListButton();
    const promptHeading = findPromptHeading();
    if (!promptHeading) return null;

    const detailRoot = findDetailRoot(backBtn || promptHeading, promptHeading);
    const title = extractDetailTitle(detailRoot, promptHeading);
    const meta = extractDetailMeta(detailRoot, title);
    const { promptMd, guideMd } = extractFullDetailBodyMarkdown(detailRoot, promptHeading, title);
    if (!promptMd && !guideMd) return null;

    return {
      title,
      meta,
      promptMd,
      guideMd,
    };
  }

  function findAssignmentListCards() {
    const cards = [];
    const seen = new Set();
    const all = document.querySelectorAll("main div, main li, main button, main a");
    for (const el of all) {
      if (el.closest("#lms-breakdown-inspector-host, #lms-breakdown-pinned-host")) continue;
      if (isHiddenOrExtUi(el)) continue;
      const txt = root.norm(el.textContent);
      if (!txt || txt.length < 20 || txt.length > 420) continue;
      if (!/Hạn nộp:|Ước tính:/i.test(txt)) continue;
      if (!/Chưa nộp|Đã nộp|Hoàn thành|Quá hạn|Đang chấm/i.test(txt)) continue;

      const nestedMatches = [...el.querySelectorAll("div, li")].filter((child) => {
        const ct = root.norm(child.textContent);
        return ct.length >= 20 && ct.length < txt.length && /Hạn nộp:/i.test(ct) && /Chưa nộp|Đã nộp|Hoàn thành|Quá hạn/i.test(ct);
      });
      if (nestedMatches.length > 0) continue;

      if ([...seen].some((s) => s.contains(el) || el.contains(s))) continue;
      seen.add(el);
      cards.push(el);
    }
    return cards;
  }

  async function waitForCondition(fn, timeoutMs = 6000, intervalMs = 150) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (scanStopRequested) return null;
      const res = fn();
      if (res) return res;
      await root.sleep(intervalMs);
    }
    return null;
  }

  function formatSingleAssignmentMd(item, ctx, headingLevel = 1) {
    const hashes = "#".repeat(headingLevel);
    const subHashes = "#".repeat(headingLevel + 1);
    const lines = [`${hashes} ${item.title}`, ""];
    if (ctx.courseName) lines.push(`- **Khóa học:** ${ctx.courseName}`);
    if (ctx.sessionLabel) lines.push(`- **Buổi / Session:** ${ctx.sessionLabel}`);
    lines.push(`- **Tên bài:** ${item.title}`);
    for (const m of item.meta || []) {
      lines.push(`- **${m.label}:** ${m.value}`);
    }
    if (item.promptMd) {
      lines.push("", `${subHashes} Đề bài / Yêu cầu`, "", item.promptMd);
    }
    if (item.guideMd) {
      lines.push("", `${subHashes} Hướng dẫn & Quy định chung`, "", item.guideMd);
    }
    lines.push("");
    return lines.join("\n");
  }

  function buildSingleFileDocument(item, ctx) {
    const body = formatSingleAssignmentMd(item, ctx, 1);
    return `${body}\n---\n\n*Nguồn: ${location.href}*\n`;
  }

  function buildBatchSummaryDocument(items, ctx) {
    const lines = [
      `# ${[ctx.sessionLabel, "Bài tập về nhà (BTVN)"].filter(Boolean).join(" — ")}`,
      "",
      ...(ctx.courseName ? [`- **Khóa học:** ${ctx.courseName}`] : []),
      ...(ctx.sessionLabel ? [`- **Buổi / Session:** ${ctx.sessionLabel}`] : []),
      `- **Số lượng bài:** ${items.length}`,
      `- **Nguồn:** ${location.href}`,
      `- **Thời gian quét:** ${new Date().toLocaleString("vi-VN")}`,
      "",
      "## Danh sách bài tập",
      "",
    ];

    items.forEach((item, idx) => {
      lines.push(`${idx + 1}. **${item.title}**`);
    });

    lines.push("", "---", "");

    items.forEach((item, idx) => {
      lines.push(formatSingleAssignmentMd({ ...item, title: `${idx + 1}. ${item.title}` }, ctx, 2));
      if (idx < items.length - 1) {
        lines.push("---", "");
      }
    });

    return lines.join("\n");
  }

  function buildFolderPrefix(ctx) {
    const coursePart = sanitizeFilenamePart(ctx.courseName || "", 28);
    const sessionPart = sanitizeFilenamePart(ctx.sessionNumber || ctx.sessionLabel || "BTVN", 24);
    const folder = [coursePart, sessionPart].filter(Boolean).join("_") || "BTVN";
    return `btvn/${folder}`;
  }

  function buildSingleFilename(item, ctx) {
    const folder = buildFolderPrefix(ctx);
    const sessionPart = sanitizeFilenamePart(ctx.sessionNumber || ctx.sessionLabel || "BTVN", 24);
    const titlePart = sanitizeFilenamePart(item.title, 60) || "bai_tap";
    return `${folder}/${sessionPart}__${titlePart}.md`;
  }

  root.stopAssignmentScanner = function () {
    scanStopRequested = true;
  };

  root.runAssignmentScanner = async function () {
    if (scanRunning) {
      return { ok: false, error: "Đang quét đề bài tập..." };
    }
    scanRunning = true;
    scanStopRequested = false;

    try {
      const ctx = findCourseContext();
      const collected = [];
      let isBatchFromList = false;

      // Case 1: User is currently viewing a single assignment detail page
      const currentItem = extractCurrentAssignmentFromDom();
      if (currentItem) {
        emitProgress({ running: true, status: `Đang xuất đề: ${currentItem.title}...` });
        collected.push(currentItem);
      } else {
        // Case 2: User is on the BTVN list view -> step through each card
        const initialCards = findAssignmentListCards();
        if (initialCards.length === 0) {
          const msg = "Hãy mở mục 'Bài tập về nhà (BTVN)' hoặc mở chi tiết 1 bài tập trên trang để quét đề.";
          emitProgress({ running: false, done: true, error: msg, status: msg });
          return { ok: false, error: msg };
        }

        isBatchFromList = true;
        const total = initialCards.length;
        for (let i = 0; i < total; i++) {
          if (scanStopRequested) break;
          const cards = findAssignmentListCards();
          const card = cards[i];
          if (!card) continue;

          emitProgress({ running: true, status: `Đang mở bài ${i + 1}/${total}...` });
          root.updatePill?.(`Quét đề BTVN (${i + 1}/${total})...`, "#38BDF8");
          card.click();

          const detail = await waitForCondition(() => extractCurrentAssignmentFromDom(), 7000, 150);
          if (detail) {
            collected.push(detail);
          }

          const backBtn = findBackToListButton();
          if (backBtn) {
            backBtn.click();
            await waitForCondition(() => findAssignmentListCards().length > 0, 7000, 150);
            await root.sleep(200);
          }
        }
      }

      if (collected.length === 0) {
        const msg = scanStopRequested ? "Đã dừng quét đề." : "Không trích xuất được nội dung đề bài tập.";
        emitProgress({ running: false, done: true, error: msg, status: msg });
        return { ok: false, error: msg };
      }

      const downloadedFiles = [];
      for (const item of collected) {
        const dlResp = await root.sendBg({
          type: "LMS_BD_EXPORT_MARKDOWN",
          filename: buildSingleFilename(item, ctx),
          content: buildSingleFileDocument(item, ctx),
        });
        if (!dlResp?.ok) {
          throw new Error(dlResp?.error || "Không thể tải file .md");
        }
        downloadedFiles.push(dlResp.filename);
      }

      if (isBatchFromList && collected.length > 1) {
        const folder = buildFolderPrefix(ctx);
        const sumResp = await root.sendBg({
          type: "LMS_BD_EXPORT_MARKDOWN",
          filename: `${folder}/_Tong_hop_BTVN.md`,
          content: buildBatchSummaryDocument(collected, ctx),
        });
        if (sumResp?.ok) downloadedFiles.push(sumResp.filename);
      }

      const doneMsg = `Đã tải ${downloadedFiles.length} file .md (${collected.length} bài tập).`;
      emitProgress({
        running: false,
        done: true,
        status: doneMsg,
        filenames: downloadedFiles,
        count: collected.length,
      });
      root.updatePill?.(doneMsg, "#22C55E");
      return { ok: true, filenames: downloadedFiles, count: collected.length };
    } catch (e) {
      const errMsg = `Lỗi quét đề: ${e.message}`;
      emitProgress({ running: false, done: true, error: e.message, status: errMsg });
      return { ok: false, error: e.message };
    } finally {
      scanRunning = false;
      scanStopRequested = false;
    }
  };
})();
