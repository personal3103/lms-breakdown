(function () {
  "use strict";

  const root = (window.__LMS_BD__ = window.__LMS_BD__ || {});
  if (root.__scannerLoaded) return;
  root.__scannerLoaded = true;

  let scannerRunning = false;
  let scannerStopRequested = false;

  function emitScanProgress(payload) {
    try {
      window.postMessage({ source: "LMS_BD_SCAN_PROGRESS", ...payload }, "*");
    } catch {}
  }

  async function postWithRateLimit(url, body) {
    for (let retry = 0; retry < 3; retry++) {
      const res = await root.apiFetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      if (res.status === 429) {
        const retryHdr = Number(res.headers.get("retry-after") || 0);
        const waitMs = Math.max(15000, Number(json?.retryAfterMs || 0), retryHdr * 1000);
        emitScanProgress({
          running: true,
          status: `Server giới hạn (429), chờ ${Math.ceil(waitMs / 1000)}s...`,
        });
        await root.sleep(waitMs);
        if (scannerStopRequested) throw new Error("Đã dừng quét theo yêu cầu.");
        continue;
      }
      return { res, json };
    }
    throw new Error("429 Too Many Requests.");
  }

  function collectLessonsFromCurriculum(node, currentSessionLabel, outMap) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) {
        collectLessonsFromCurriculum(item, currentSessionLabel, outMap);
      }
      return;
    }

    let sessLabel = currentSessionLabel;
    if (Array.isArray(node.lessons) || Array.isArray(node.items)) {
      const n = node.n ?? node.sessionNumber ?? node.order;
      const rawTitle = node.title || node.name || node.sessionName || "";
      if (n !== undefined && n !== null) {
        sessLabel = `Buổi ${n}`;
      } else if (/Buổi\s*\d+|Session\s*\d+/i.test(rawTitle)) {
        sessLabel = rawTitle.match(/(Buổi\s*\d+|Session\s*\d+)/i)[1];
      }
    }

    const isContainer =
      Array.isArray(node.lessons) ||
      Array.isArray(node.items) ||
      Array.isArray(node.sessions) ||
      Array.isArray(node.modules) ||
      Boolean(node.detail || node.outline || node.curriculum);
    const lid =
      node.lessonId ||
      (!isContainer && typeof node._id === "string" ? node._id : "") ||
      (!isContainer && typeof node.id === "string" && (node.title || node.name) ? node.id : "");
    if (lid && /^[a-f0-9]{16,32}$/i.test(String(lid))) {
      if (!outMap.has(lid)) {
        outMap.set(lid, {
          lessonId: lid,
          sessionLabel: sessLabel || "",
          lessonName: root.norm(node.title || node.name || ""),
          status: node.status || "",
        });
      }
    }

    for (const key of ["sessions", "modules", "lessons", "items", "detail", "data", "outline", "curriculum"]) {
      if (node[key] && typeof node[key] === "object") {
        collectLessonsFromCurriculum(node[key], sessLabel, outMap);
      }
    }
  }

  function requestLessonsFromPageBridge(timeoutMs = 1000) {
    return new Promise((resolve) => {
      const reqId = `scan_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      let settled = false;
      const done = (lessons) => {
        if (settled) return;
        settled = true;
        window.removeEventListener("message", onMsg);
        clearTimeout(timer);
        resolve(Array.isArray(lessons) ? lessons : []);
      };
      const onMsg = (ev) => {
        if (ev.source !== window || !ev.data) return;
        if (ev.data.source === "LMS_BD_DISCOVER_LESSONS_RESULT" && ev.data.reqId === reqId) {
          done(ev.data.lessons);
        }
      };
      const timer = setTimeout(() => done([]), timeoutMs);
      window.addEventListener("message", onMsg);
      window.postMessage({ source: "LMS_BD_DISCOVER_LESSONS", reqId }, "*");
    });
  }

  async function discoverLessons(mode) {
    const curMeta = root.extractLessonMetaFromDom();
    if (mode === "current") {
      return curMeta.lessonId ? [curMeta] : [];
    }

    const outMap = new Map();
    const mergeLesson = (it) => {
      if (!it || !it.lessonId) return;
      const lid = String(it.lessonId).trim();
      if (!lid) return;
      const prev = outMap.get(lid) || {
        lessonId: lid,
        sessionLabel: "",
        lessonName: "",
        status: "",
      };
      outMap.set(lid, {
        lessonId: lid,
        sessionLabel: String(it.sessionLabel || prev.sessionLabel || "").trim(),
        lessonName: String(it.lessonName || prev.lessonName || "").trim(),
        status: String(it.status || prev.status || "").toLowerCase(),
      });
    };

    try {
      const bridged = await requestLessonsFromPageBridge(1000);
      for (const it of bridged) mergeLesson(it);
    } catch {}

    const courseId = root.getCourseId();
    if (courseId) {
      for (const ep of [
        `/v1/student/courses/${courseId}/curriculum`,
        `/v1/student/courses/${courseId}/detail`,
        `/v1/student/courses/${courseId}`,
        `/v1/student/progress/courses/${courseId}`,
      ]) {
        try {
          const res = await root.apiFetch(ep);
          if (res.ok) {
            const json = await res.json().catch(() => null);
            if (json) collectLessonsFromCurriculum(json, "", outMap);
          }
        } catch {}
      }
    }

    // Merge DOM links
    try {
      document.querySelectorAll('a[href*="/lessons/"]').forEach((a) => {
        const href = a.getAttribute("href") || "";
        const m = href.match(/\/lessons\/([^/?#]+)/);
        if (!m) return;
        mergeLesson({
          lessonId: m[1],
          sessionLabel: "",
          lessonName: root.norm(a.textContent || ""),
          status: "",
        });
      });
    } catch {}

    if (curMeta.lessonId) {
      mergeLesson(curMeta);
    }

    return [...outMap.values()].filter((it) => it.status !== "locked");
  }

  function buildNextMultiSubset(options, triedComboKeys) {
    const ids = options.map((o) => o._id || o.id).filter(Boolean);
    const n = ids.length;
    for (let size = 2; size <= Math.min(4, n); size++) {
      const combo = [];
      const pick = (start) => {
        if (combo.length === size) {
          const key = combo.join(",");
          if (!triedComboKeys.has(key)) {
            triedComboKeys.add(key);
            return [...combo];
          }
          return null;
        }
        for (let i = start; i < n; i++) {
          combo.push(ids[i]);
          const found = pick(i + 1);
          combo.pop();
          if (found) return found;
        }
        return null;
      };
      const found = pick(0);
      if (found) return found;
    }
    return null;
  }

  async function scanVideoAnswers(lessonId, lesson, progress, meta) {
    const rawQuestions = lesson?.video?.questions || [];
    if (rawQuestions.length === 0) return 0;

    const vidProg = progress?.components?.video || {};
    const correctMap = {};
    const wrongMap = {};
    const triedMulti = {};

    rawQuestions.forEach((q) => {
      const qid = q._id || q.id;
      wrongMap[qid] = new Set();
      triedMulti[qid] = new Set();
    });

    (vidProg.answers || []).forEach((a) => {
      const qid = a?.questionId;
      if (!qid || !wrongMap[qid]) return;
      const ids = Array.isArray(a.selectedOptionIds) ? a.selectedOptionIds : [a.selectedOptionIds];
      if (a.isCorrect === true && ids.length) correctMap[qid] = ids;
      else if (a.isCorrect === false) {
        if (ids.length === 1 && ids[0]) wrongMap[qid].add(ids[0]);
        else if (ids.length > 1) triedMulti[qid].add(ids.join(","));
      }
    });

    // If lesson video is already done or unlocked, probe any missing question optionIds
    for (let round = 0; round < 10; round++) {
      if (scannerStopRequested) break;
      const pending = rawQuestions.filter((q) => !(Array.isArray(correctMap[q._id || q.id]) && correctMap[q._id || q.id].length > 0));
      if (pending.length === 0) break;

      const pickedMap = {};
      pending.forEach((q) => {
        const qid = q._id || q.id;
        const opts = q.options || [];
        const nextSingle = opts.map((o) => o._id || o.id).find((id) => !wrongMap[qid].has(id));
        if (nextSingle && q.type !== "MULTIPLE_CHOICE") {
          pickedMap[qid] = [nextSingle];
        } else {
          const combo = buildNextMultiSubset(opts, triedMulti[qid]);
          if (combo) pickedMap[qid] = combo;
          else if (nextSingle) pickedMap[qid] = [nextSingle];
        }
      });

      const batchAnswers = pending
        .filter((q) => pickedMap[q._id || q.id]?.length)
        .map((q) => ({ questionId: q._id || q.id, selectedOptionIds: pickedMap[q._id || q.id] }));
      if (batchAnswers.length === 0) break;

      const { res, json } = await postWithRateLimit(`/v1/student/progress/lessons/${lessonId}/video`, {
        answers: batchAnswers,
        watchPercent: 100,
      });
      if (!res.ok) break;
      const results = json?.data?.results || [];
      pending.forEach((q) => {
        const qid = q._id || q.id;
        const r = results.find((x) => x.questionId === qid);
        if (r?.isCorrect === true) {
          correctMap[qid] = pickedMap[qid];
        } else {
          const sent = pickedMap[qid] || [];
          if (sent.length === 1) wrongMap[qid].add(sent[0]);
        }
      });
      await root.sleep(350);
    }

    const items = [];
    for (const q of rawQuestions) {
      const qid = q._id || q.id;
      const ids = correctMap[qid];
      if (!Array.isArray(ids) || ids.length === 0) continue;
      const texts = ids
        .map((oid) => (q.options || []).find((o) => (o._id || o.id) === oid))
        .filter(Boolean)
        .map((o) => root.stripHtml(o.content));
      items.push({
        questionId: qid,
        questionText: root.stripHtml(q.content),
        type: q.type || "SINGLE_CHOICE",
        correctOptionIds: ids,
        correctOptionTexts: texts,
        passed: true,
      });
    }

    return saveScannedAnswers({ lessonId, meta, stage: "video", items });
  }

  function cleanOfficialReadingHint(rawHint) {
    const clean = root.stripHtml(rawHint || "");
    if (!clean) return "";
    const m = clean.match(/^(.*?)\s*Tiêu chí chấm\s*:/i);
    if (m && m[1].trim().length >= 40) {
      return m[1].trim();
    }
    return clean;
  }

  async function scanReadingAnswers(lessonId, lesson, progress, meta) {
    const rawQ = lesson?.reading?.questions || lesson?.readingQuestions || [];
    if (rawQ.length === 0) return 0;

    const rdProg = progress?.components?.reading || {};
    const aiResultsMap = {};
    (rdProg.aiResults || []).forEach((r) => {
      if (r?.questionId) aiResultsMap[r.questionId] = r;
    });
    const prevAnswersMap = {};
    (rdProg.answers || []).forEach((a) => {
      if (a?.questionId && a.textAnswer) prevAnswersMap[a.questionId] = a.textAnswer;
    });

    const items = [];
    for (const q of rawQ) {
      const qid = q._id || q.id;
      const official = cleanOfficialReadingHint(q.options?.[0]?.content || "");
      const prev = String(prevAnswersMap[qid] || "").trim();
      const prevOk = prev && (rdProg.done === true || Number(aiResultsMap[qid]?.score || 0) >= 70);
      const finalAns = official || (prevOk ? prev : "");
      if (!finalAns) continue;

      items.push({
        questionId: qid,
        questionText: root.stripHtml(q.content),
        type: "TEXT",
        answer: finalAns,
        score: official ? 100 : aiResultsMap[qid]?.score ?? 100,
        passed: true,
      });
    }

    return saveScannedAnswers({ lessonId, meta, stage: "read", items });
  }

  async function solveCompletedQuizByDelta(lessonId, questions, initialMap) {
    const selMap = {};
    questions.forEach((q) => {
      selMap[q.id] = initialMap[q.id]?.length ? [...initialMap[q.id]] : q.options[0] ? [q.options[0].id] : [];
    });

    const submit = async (map) => {
      const { res, json } = await postWithRateLimit(`/v1/student/progress/lessons/${lessonId}/quiz`, {
        answers: questions.map((q) => ({ questionId: q.id, selectedOptionIds: map[q.id] || [] })),
      });
      if (!res.ok) return null;
      const payload = json?.data || json || {};
      return payload?.result || null;
    };

    let baseRes = await submit(selMap);
    if (!baseRes) return null;
    let k0 = Number(baseRes.correctCount ?? 0);
    if (baseRes.passed || k0 >= questions.length) return selMap;

    for (let i = 0; i < questions.length; i++) {
      if (scannerStopRequested) break;
      if (k0 >= questions.length) break;
      const q = questions[i];
      if (q.type === "MULTIPLE_CHOICE" || q.options.length <= 1) continue;

      const origId = selMap[q.id][0];
      for (const opt of q.options) {
        if (opt.id === origId) continue;
        if (scannerStopRequested) break;
        const probeMap = { ...selMap, [q.id]: [opt.id] };
        await root.sleep(320);
        const r = await submit(probeMap);
        if (!r) break;
        const k1 = Number(r.correctCount ?? k0);
        if (r.passed || k1 >= questions.length) {
          return probeMap;
        }
        if (k1 > k0) {
          // opt.id is correct!
          selMap[q.id] = [opt.id];
          k0 = k1;
          break;
        }
        if (k1 < k0) {
          // origId was already correct!
          selMap[q.id] = [origId];
          break;
        }
        // k1 === k0 -> both origId and opt.id are wrong, continue trying next option
      }
    }
    return k0 >= questions.length ? selMap : null;
  }

  async function scanQuizAnswers(lessonId, lesson, progress, meta) {
    const quizId = lesson?.quizId || lesson?.quiz?._id || lesson?.quiz?.id;
    if (!quizId) return 0;

    const quizProg = progress?.components?.quiz || {};
    if (!quizProg.done) return 0;

    const qRes = await root.apiFetch(`/v1/student/quizzes/${quizId}`);
    if (!qRes.ok) return 0;
    const qJson = await qRes.json().catch(() => null);
    const quizData = qJson?.data || qJson || {};
    const questions = (quizData.questions || []).map((q, idx) => ({
      index: idx,
      id: q._id || q.id,
      type: q.type || "SINGLE_CHOICE",
      content: root.stripHtml(q.content),
      options: (q.options || []).map((o, oi) => ({
        letter: String.fromCharCode(65 + oi),
        id: o._id || o.id,
        text: root.stripHtml(o.content),
      })),
    }));
    if (questions.length === 0) return 0;

    let solvedMap = null;
    const latest = quizProg.latestAnswers;
    if (Array.isArray(latest) && latest.length >= questions.length) {
      solvedMap = {};
      latest.forEach((a) => {
        const qid = a?.questionId;
        const ids = Array.isArray(a?.selectedOptionIds) ? a.selectedOptionIds : [];
        if (qid && ids.length > 0) solvedMap[qid] = ids;
      });
    } else {
      // Completed quizzes allow unlimited retries: solve by baseline delta elimination
      solvedMap = await solveCompletedQuizByDelta(lessonId, questions, {});
    }

    if (!solvedMap) return 0;
    const items = [];
    for (const q of questions) {
      const ids = solvedMap[q.id];
      if (!Array.isArray(ids) || ids.length === 0) continue;
      const texts = ids.map((oid) => q.options.find((o) => o.id === oid)?.text).filter(Boolean);
      items.push({
        questionId: q.id,
        questionText: q.content,
        type: q.type,
        correctOptionIds: ids,
        correctOptionTexts: texts,
        passed: true,
      });
    }

    return saveScannedAnswers({ lessonId, meta, stage: "quiz", quizId, items });
  }

  async function saveScannedAnswers(payload) {
    if (payload.items.length === 0) return 0;
    const response = await root.sendBg({ type: "LMS_BD_ANSWERS_SAVE", ...payload });
    if (!response?.ok) throw new Error(response?.error || "Không lưu được đáp án.");
    return response.savedCount;
  }

  root.stopAnswerScanner = function () {
    scannerStopRequested = true;
  };

  root.runAnswerScanner = async function (mode = "course") {
    if (scannerRunning) {
      return { ok: false, error: "Đang quét đáp án..." };
    }
    scannerRunning = true;
    scannerStopRequested = false;

    let scannedLessons = 0;
    let savedQuestions = 0;
    try {
      emitScanProgress({ running: true, status: "Đang lấy danh sách bài học...", scannedLessons: 0, totalLessons: 0, savedQuestions: 0 });
      const targets = await discoverLessons(mode);
      const totalLessons = targets.length;
      if (totalLessons === 0) {
        const msg = "Không tìm thấy bài học nào để quét.";
        emitScanProgress({ running: false, done: true, status: msg, scannedLessons: 0, totalLessons: 0, savedQuestions: 0 });
        return { ok: true, scannedLessons: 0, totalLessons: 0, savedQuestions: 0 };
      }

      for (let i = 0; i < targets.length; i++) {
        if (scannerStopRequested) break;
        const item = targets[i];
        const lid = item.lessonId;
        const label = [item.sessionLabel, item.lessonName || lid.slice(-6)].filter(Boolean).join(" — ");
        emitScanProgress({
          running: true,
          status: `Đang quét (${i + 1}/${totalLessons}): ${label}...`,
          scannedLessons,
          totalLessons,
          savedQuestions,
        });
        root.updatePill?.(`Quét đáp án (${i + 1}/${totalLessons}): ${label}`, "#38BDF8");

        const res = await root.apiFetch(`/v1/student/progress/lessons/${lid}`).catch(() => null);
        if (!res || !res.ok) continue;
        const json = await res.json().catch(() => null);
        const lesson = json?.data?.lesson || {};
        const progress = json?.data?.progress || {};

        const meta = {
          lessonId: lid,
          courseId: root.getCourseId(),
          url: location.href,
          sessionLabel: item.sessionLabel || lesson?.sessionName || (lesson?.sessionNumber ? `Buổi ${lesson.sessionNumber}` : ""),
          lessonName: root.norm(lesson?.name || lesson?.title || item.lessonName || lid),
        };

        const vCnt = await scanVideoAnswers(lid, lesson, progress, meta).catch(() => 0);
        const rCnt = await scanReadingAnswers(lid, lesson, progress, meta).catch(() => 0);
        const qCnt = await scanQuizAnswers(lid, lesson, progress, meta).catch(() => 0);

        scannedLessons++;
        savedQuestions += vCnt + rCnt + qCnt;
        await root.sleep(300);
      }

      let finalStatus = scannerStopRequested
        ? `Đã dừng quét: ${scannedLessons}/${totalLessons} bài (${savedQuestions} câu).`
        : `Quét xong ${scannedLessons}/${totalLessons} bài — đã lưu ${savedQuestions} câu vào kho đáp án.`;
      let exportError;
      if (savedQuestions > 0) {
        emitScanProgress({ running: true, status: "Đang cập nhật file answers.json…" });
        try {
          const result = await root.sendBg({ type: "LMS_BD_ANSWERS_EXPORT" });
          if (!result?.ok) throw new Error(result?.error || "Không xuất được file.");
          finalStatus += ` Đang tải ${result.filename}.`;
        } catch (error) {
          exportError = error.message;
          finalStatus += " Xuất file gặp lỗi. Bấm Tải Answers để thử lại.";
        }
      }
      emitScanProgress({
        running: false,
        done: true,
        status: finalStatus,
        error: exportError,
        scannedLessons,
        totalLessons,
        savedQuestions,
      });
      root.updatePill?.(finalStatus, exportError ? "#F59E0B" : "#22C55E");
      return { ok: true, scannedLessons, totalLessons, savedQuestions };
    } catch (e) {
      const errStatus = `Lỗi quét đáp án: ${e.message}`;
      emitScanProgress({ running: false, done: true, error: e.message, status: errStatus, scannedLessons, savedQuestions });
      return { ok: false, error: e.message };
    } finally {
      scannerRunning = false;
      scannerStopRequested = false;
    }
  };
})();
