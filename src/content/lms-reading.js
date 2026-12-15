(function () {
  "use strict";

  const root = (window.__LMS_BD__ = window.__LMS_BD__ || {});
  if (root.__readingLoaded) return;
  root.__readingLoaded = true;

  const READING_SYSTEM_PROMPT = `Answer open-ended reading questions strictly from the provided lesson text.
Rules:
- Reply in clear, accurate, concise English; preserve exact filenames, code identifiers, commands, and values from the lesson.
- Ground every point in the reading; cover all parts of each question directly with no preamble, filler, or emojis.
- Return ONLY valid JSON: {"answers":[{"index":1,"questionId":"<id>","answer":"<English answer>"}]}`;

  async function unlockReading90(lessonId) {
    try {
      localStorage.setItem(`lms.reading-questions-revealed.${lessonId}`, "1");
    } catch {}

    const ifr = root.getReadingIframe();
    if (ifr) {
      for (let w = 0; w < 12; w++) {
        try {
          if (ifr.contentDocument?.readyState === "complete" && ifr.contentDocument?.body?.innerText?.trim()) {
            break;
          }
        } catch {}
        await root.sleep(250);
      }
      try {
        const doc = ifr.contentDocument;
        const se = doc?.scrollingElement || doc?.documentElement || doc?.body;
        if (se) {
          const maxScroll = Math.max(0, se.scrollHeight - se.clientHeight);
          se.scrollTop = Math.ceil(maxScroll * 0.96);
          doc.dispatchEvent(new Event("scroll", { bubbles: true }));
          doc.defaultView?.dispatchEvent(new Event("scroll"));
          await root.sleep(100);
          se.scrollTop = maxScroll;
          doc.dispatchEvent(new Event("scroll", { bubbles: true }));
          doc.defaultView?.dispatchEvent(new Event("scroll"));
        }
      } catch {}
    }

    const section = document.querySelector("main section") || document.querySelector("section");
    const scrollers = [...(section ? section.querySelectorAll("*") : document.querySelectorAll("*"))].filter((el) => {
      if (root.pill?.contains(el)) return false;
      const st = getComputedStyle(el);
      return (st.overflowY === "auto" || st.overflowY === "scroll") && el.scrollHeight > el.clientHeight + 40;
    });
    for (const el of scrollers) {
      el.scrollTop = el.scrollHeight;
      el.dispatchEvent(new Event("scroll", { bubbles: true }));
    }
  }

  async function fillReadingEditors(questions, answersMap, aiResultsMap) {
    const asides = [...document.querySelectorAll("aside")];
    const aside =
      asides.find((a) => a.querySelector('[role="tablist"]') || a.querySelector(".ProseMirror")) ||
      asides[asides.length - 1];
    if (!aside) return 0;

    const tabs = [...aside.querySelectorAll('[role="tablist"] [role="tab"]')];
    let filled = 0;

    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      const ans = answersMap[q.id];
      if (!ans || !ans.trim()) continue;
      if (aiResultsMap[q.id]?.score >= 70) continue;

      if (tabs[i]) {
        tabs[i].click();
        await root.sleep(140);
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
        await root.sleep(80);
      }
    }
    return filled;
  }

  async function savePassedReadingAnswers(lessonId, lesson, questions, answersMap, aiResultsMap, stageDone = false) {
    const items = [];
    for (const q of questions) {
      const ans = String(answersMap[q.id] || "").trim();
      if (!ans) continue;
      const res = aiResultsMap[q.id];
      const passed = stageDone || (res && Number(res.score) >= 70);
      if (!passed) continue;
      items.push({
        questionId: q.id,
        questionText: q.content,
        type: "TEXT",
        answer: ans,
        score: res?.score ?? 100,
        passed: true,
      });
    }
    if (items.length > 0) {
      await root.saveAnswersToBank?.("read", lessonId, lesson, items);
    }
  }

  function renderReadingInspector(readingText, questions, answersMap, aiResultsMap) {
    if (typeof root.updateInspector !== "function") return;
    const items = questions.map((q) => {
      const res = aiResultsMap[q.id];
      const ans = answersMap[q.id];
      const passed = res && res.score >= 70;
      return {
        title: `Câu ${q.index + 1}: ${q.content}`,
        answer: ans ? `→ ${ans}` : "(Chưa có câu trả lời)",
        meta: res ? `Điểm: ${res.score}/100${res.comment ? ` — ${res.comment}` : ""}` : "Chưa chấm",
        tone: res ? (passed ? "ok" : "err") : "",
      };
    });
    root.updateInspector({ stage: "read", readingText: readingText || "", items });
  }

  root.runReadingStage = async function (lessonId, lesson, progress) {
    const rdProg = progress?.components?.reading || {};
    const rawQ = lesson?.reading?.questions || lesson?.readingQuestions || [];
    const questions = rawQ.map((q, idx) => ({
      index: idx,
      id: q._id || q.id,
      content: root.stripHtml(q.content),
    }));
    const aiResultsMap = {};
    (rdProg.aiResults || []).forEach((r) => {
      if (r?.questionId) aiResultsMap[r.questionId] = r;
    });
    const answersMap = {};
    (rdProg.answers || []).forEach((a) => {
      if (a?.questionId && a.textAnswer) answersMap[a.questionId] = a.textAnswer;
    });

    const readingTextPreview = await root.extractReadingContent(lesson).catch(() => "");
    renderReadingInspector(readingTextPreview, questions, answersMap, aiResultsMap);

    if (rdProg.done) {
      await savePassedReadingAnswers(lessonId, lesson, questions, answersMap, aiResultsMap, true);
      root.updatePill("Reading passed, advancing...", "#22C55E", "read");
      const moved = await root.moveToNextStageOrLesson("read");
      if (!moved) root.state.blockedStageKeys.add(`${lessonId}:read`);
      return;
    }

    root.updatePill("Reading: Unlocking 90%...", "#38BDF8", "read");
    await unlockReading90(lessonId);

    if (questions.length === 0) {
      for (let t = 0; t < 3; t++) {
        const res = await root.apiFetch(`/v1/student/progress/lessons/${lessonId}/reading`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ answers: [] }),
        });
        const json = await res.json().catch(() => ({}));
        if (res.status === 429 && json?.retryAfterMs) {
          const waitMs = Math.min(30000, Number(json.retryAfterMs) + 300);
          root.updatePill(`Reading: Wait ${Math.ceil(waitMs / 1000)}s...`, "#F59E0B", "read");
          await root.sleep(waitMs);
          continue;
        }
        if (!res.ok) throw new Error(json?.message || `HTTP ${res.status}`);
        break;
      }
      if (!(await root.moveToNextStageOrLesson("read"))) location.reload();
      return;
    }

    const readingText = readingTextPreview || (await root.extractReadingContent(lesson));
    if (!readingText) throw new Error("Failed to extract reading content.");
    renderReadingInspector(readingText, questions, answersMap, aiResultsMap);

    for (let attempt = 0; attempt < 3; attempt++) {
      if (!root.state.config.autoEnabled) return;
      const pending = questions.filter((q) => !(aiResultsMap[q.id]?.score >= 70));
      if (pending.length === 0) break;

      const bankMatches =
        attempt === 0
          ? (await root.lookupAnswersFromBank?.("read", lessonId, lesson, pending)) || {}
          : {};
      pending.forEach((q) => {
        if (bankMatches[q.id]?.answer && !answersMap[q.id]) {
          answersMap[q.id] = bankMatches[q.id].answer;
        }
      });
      const aiPending = pending.filter((q) => !bankMatches[q.id]?.answer);

      if (aiPending.length > 0) {
        root.updatePill(`Reading: Calling AI (${aiPending.length} Qs, try ${attempt + 1})...`, "#38BDF8", "read");
        const qBlock = aiPending
          .map((q) => {
            const prev = aiResultsMap[q.id];
            const prevHint = prev?.comment
              ? `\nPrevious grader feedback (${prev.score}/100): ${prev.comment}`
              : "";
            return `Q${q.index + 1} (id:"${q.id}"): ${q.content}${prevHint}`;
          })
          .join("\n\n");

        const userPrompt =
          `READING:\n"""\n${readingText.slice(0, 120000)}\n"""\n\n` +
          `QUESTIONS:\n${qBlock}\n\n` +
          `Output ONLY valid JSON: {"answers":[{"index":1,"questionId":"<id>","answer":"<English answer>"}]}`;

        const rawAi = await root.callAi(
          [
            { role: "system", content: READING_SYSTEM_PROMPT },
            { role: "user", content: userPrompt },
          ],
          0.2,
        );
        const parsed = root.parseJsonFromAi(rawAi);
        const arr = Array.isArray(parsed) ? parsed : parsed?.answers || [];
        aiPending.forEach((q, idx) => {
          const item = arr.find((x) => x?.questionId === q.id) || arr.find((x) => Number(x?.index) === q.index + 1) || arr[idx];
          if (item?.answer?.trim()) answersMap[q.id] = item.answer.trim();
        });
      } else {
        root.updatePill(`Reading: Dùng đáp án đã lưu (0 AI), đang điền ${pending.length} câu...`, "#22C55E", "read");
      }

      await fillReadingEditors(questions, answersMap, aiResultsMap);
      renderReadingInspector(readingText, questions, answersMap, aiResultsMap);

      // Chuyển tới tab câu cuối để nút "Nộp bài đọc" / "Nộp lại để chấm" hiện trên UI
      const asides = [...document.querySelectorAll("aside")];
      const qAside =
        asides.find((a) => a.querySelector('[role="tablist"]') || a.querySelector(".ProseMirror")) ||
        asides[asides.length - 1];
      const qTabs = qAside ? [...qAside.querySelectorAll('[role="tablist"] [role="tab"]')] : [];
      if (qTabs.length > 0) {
        qTabs[qTabs.length - 1].click();
        await root.sleep(200);
      }

      root.updatePill("Reading: Clicking submit on UI...", "#38BDF8", "read");
      let submitted = false;
      for (let w = 0; w < 3; w++) {
        root.state.lastReadingBridge = null;
        const webSubmitBtn = root.findPageButton(/Nộp bài đọc|Nộp lại để chấm/i);
        let bridgeRes = null;

        if (webSubmitBtn) {
          webSubmitBtn.click();
          for (let wait = 0; wait < 120; wait++) {
            if (root.state.lastReadingBridge) {
              bridgeRes = root.state.lastReadingBridge;
              break;
            }
            await root.sleep(350);
          }
        }

        // Fallback API nếu nút web không có hoặc không bắt được response
        if (!bridgeRes) {
          const res = await root.apiFetch(`/v1/student/progress/lessons/${lessonId}/reading`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              answers: pending.map((q) => ({ questionId: q.id, textAnswer: (answersMap[q.id] || "").trim() })),
            }),
          });
          const json = await res.json().catch(() => ({}));
          bridgeRes = { status: res.status, payload: json?.data || json };
        }

        const payload = bridgeRes.payload || {};
        if (bridgeRes.status === 429 && payload?.retryAfterMs) {
          const waitMs = Math.min(30000, Number(payload.retryAfterMs) + 500);
          root.updatePill(`Reading: Cooldown ${Math.ceil(waitMs / 1000)}s...`, "#F59E0B", "read");
          await root.sleep(waitMs);
          continue;
        }
        if (bridgeRes.status >= 400) {
          throw new Error(payload?.message || `HTTP ${bridgeRes.status}`);
        }

        const rd = payload?.components?.reading || {};
        (rd.aiResults || []).forEach((r) => {
          if (r?.questionId) aiResultsMap[r.questionId] = r;
        });
        await savePassedReadingAnswers(lessonId, lesson, questions, answersMap, aiResultsMap, Boolean(rd.done));
        renderReadingInspector(readingText, questions, answersMap, aiResultsMap);
        submitted = true;

        if (rd.done) {
          root.updatePill(`Reading passed (${rd.aiAverageScore}/100)! Advancing...`, "#22C55E", "read");
          let clickedNext = false;
          for (let k = 0; k < 10; k++) {
            const completeBtn = root.findPageButton(/Hoàn thành chặng|Trắc nghiệm/i);
            if (completeBtn) {
              completeBtn.click();
              clickedNext = true;
              await root.sleep(800);
              break;
            }
            await root.sleep(300);
          }
          if (!clickedNext || root.detectActiveStage() === "read") {
            location.reload();
          }
          return;
        }

        root.updatePill(`Reading ${rd.aiAverageScore ?? 0}/100, retrying...`, "#F59E0B", "read");
        // Chờ nút hết cooldown nếu server có cooldown giữa các lần chấm
        for (let cd = 0; cd < 20; cd++) {
          if (root.findPageButton(/Nộp lại để chấm|Nộp bài đọc/i)) break;
          await root.sleep(500);
        }
        break;
      }
      if (!submitted) break;
    }
    throw new Error("Reading failed to reach 70/100 after 3 attempts.");
  };
})();
