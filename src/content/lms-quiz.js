(function () {
  "use strict";

  const root = (window.__LMS_BD__ = window.__LMS_BD__ || {});
  if (root.__quizLoaded) return;
  root.__quizLoaded = true;

  const QUIZ_SYSTEM_PROMPT = `Solve technical multiple-choice questions using the lesson context when provided.
Rules:
- Analyze code, commands, and requirements carefully before choosing.
- SINGLE_CHOICE: pick 1 letter (["A"]). MULTIPLE_CHOICE: pick all correct letters (["A","C"]).
- Never pick options marked [EXCLUDED]. Write "reason" in concise English (<= 1 sentence).
- Return ONLY valid JSON: {"answers":[{"index":1,"questionId":"<id>","reason":"<brief English reason>","selectedLetters":["A"]}]}`;

  async function autoClickQuizOptions(questions, selectedMap) {
    for (let step = 0; step < questions.length + 2; step++) {
      const prevBtn = root.findPageButton(/Câu trước/i);
      if (!prevBtn) break;
      prevBtn.click();
      await root.sleep(85);
    }

    let clickedCount = 0;
    const seenQIds = new Set();

    for (let step = 0; step < questions.length + 2; step++) {
      const pageText = root.norm(document.body.textContent || "");
      const matchedQ = questions.find((q) => {
        const clean = root.norm(q.content);
        const snippet = clean.slice(0, Math.min(45, clean.length));
        return snippet && pageText.includes(snippet);
      });

      if (matchedQ && !seenQIds.has(matchedQ.id)) {
        seenQIds.add(matchedQ.id);
        const chosenIds = selectedMap[matchedQ.id] || [];
        const candidates = [
          ...document.querySelectorAll('button, label, [role="radio"], [role="checkbox"], [role="option"], [class*="cursor-pointer"]'),
        ].filter((el) => !root.pill?.contains(el) && root.isVisible(el));

        for (const oid of chosenIds) {
          const opt = matchedQ.options.find((o) => o.id === oid);
          if (!opt) continue;
          const targetTxt = root.norm(opt.text);
          const snippet = targetTxt.slice(0, Math.min(40, targetTxt.length));
          const matches = candidates.filter((el) => {
            const t = root.norm(el.innerText || el.textContent);
            return t.includes(snippet) && t.length < targetTxt.length + 45;
          });
          const bestEl = matches.sort((a, b) => (a.innerText || a.textContent).length - (b.innerText || b.textContent).length)[0];
          if (bestEl) {
            bestEl.click();
            clickedCount++;
            await root.sleep(80);
          }
        }
      }

      const nextBtn = root.findPageButton(/Câu sau/i);
      if (!nextBtn) break;
      nextBtn.click();
      await root.sleep(110);
    }
    return clickedCount;
  }

  function renderQuizInspector(questions, selectedMap, correctMap, wrongMap, reasonMap, attemptLabel = "") {
    if (typeof root.updateInspector !== "function") return;
    const items = questions.map((q) => {
      const chosenIds = selectedMap[q.id] || [];
      const chosenText = chosenIds
        .map((oid) => q.options.find((o) => o.id === oid)?.text || oid)
        .join(" | ");
      const isOk = Boolean(correctMap[q.id]?.length);
      const wrongCount = wrongMap[q.id]?.size || 0;
      const reason = reasonMap[q.id] ? `Lý do: ${reasonMap[q.id]}` : "";
      const metaParts = [attemptLabel, reason, wrongCount > 0 ? `Đã loại ${wrongCount} đáp án sai` : ""].filter(Boolean);
      return {
        title: `Câu ${q.index + 1}: ${q.content}`,
        answer: chosenText ? `→ ${chosenText}` : "(Chưa chọn)",
        meta: metaParts.join(" · "),
        tone: isOk ? "ok" : wrongCount > 0 ? "err" : "",
      };
    });
    root.updateInspector({ stage: "quiz", readingText: "", items });
  }

  root.runQuizStage = async function (lessonId, lesson, progress) {
    if (progress?.components?.quiz?.done) {
      root.updatePill("Quiz passed! Completing lesson...", "#22C55E", "quiz");
      const moved = await root.moveToNextStageOrLesson("quiz");
      if (!moved) root.state.blockedStageKeys.add(`${lessonId}:quiz`);
      return;
    }

    const bodyTextNow = root.norm(document.body?.textContent || "");
    if (/Đã hết lượt làm bài|Số lượt còn lại:\s*0\//i.test(bodyTextNow)) {
      root.state.config.autoEnabled = false;
      await root.sendBg({ type: "LMS_BD_SAVE_CONFIG", patch: { autoEnabled: false } }).catch(() => {});
      root.updatePill("Quiz locked (0 attempts left). Auto stopped.", "#EF4444", "quiz");
      return;
    }

    const quizId = lesson?.quizId || lesson?.quiz?._id || lesson?.quiz?.id;
    if (!quizId) {
      root.state.blockedStageKeys.add(`${lessonId}:quiz`);
      return;
    }

    const qRes = await root.apiFetch(`/v1/student/quizzes/${quizId}`);
    if (!qRes.ok) throw new Error(`HTTP ${qRes.status} loading quiz`);
    const qJson = await qRes.json();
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

    if (questions.length === 0) {
      root.state.blockedStageKeys.add(`${lessonId}:quiz`);
      return;
    }

    const readingCtx = await root.extractReadingContent(lesson);
    const correctMap = {};
    const wrongMap = {};
    const reasonMap = {};
    const attemptHistory = [];
    let selectedMap = {};

    renderQuizInspector(questions, selectedMap, correctMap, wrongMap, reasonMap, "Sẵn sàng");

    const recordQuizFeedback = (payload) => {
      const result = payload?.result;
      const items =
        result?.results ||
        result?.answers ||
        result?.questionResults ||
        payload?.progress?.components?.quiz?.latestAnswers ||
        [];
      if (Array.isArray(items)) {
        items.forEach((it) => {
          const qid = it?.questionId;
          if (!qid) return;
          const chosen = Array.isArray(it.selectedOptionIds) && it.selectedOptionIds.length
            ? it.selectedOptionIds
            : selectedMap[qid] || [];
          if (it.isCorrect === true && chosen.length) correctMap[qid] = chosen;
          else if (it.isCorrect === false && chosen.length) {
            if (!wrongMap[qid]) wrongMap[qid] = new Set();
            chosen.forEach((oid) => wrongMap[qid].add(oid));
          }
        });
      }
    };

    const maxAttempts = 3;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (!root.state.config.autoEnabled) return;

      const pending = questions.filter((q) => !(correctMap[q.id]?.length));
      root.updatePill(`Quiz: Calling AI (${pending.length} Qs, try ${attempt + 1})...`, "#38BDF8", "quiz");

      const qBlock = pending
        .map((q) => {
          const wrongSet = wrongMap[q.id] || new Set();
          const opts = q.options
            .map((o) => `  ${o.letter}. ${o.text}${wrongSet.has(o.id) ? " [EXCLUDED]" : ""}`)
            .join("\n");
          const prevChosen = selectedMap[q.id]?.length
            ? `\nPrevious pick: ${selectedMap[q.id].map((oid) => q.options.find((o) => o.id === oid)?.letter || oid).join(", ")}`
            : "";
          return `Q${q.index + 1} (id:"${q.id}", type:"${q.type}"): ${q.content}\n${opts}${prevChosen}`;
        })
        .join("\n\n");

      const note =
        attempt > 0 && root.state.lastQuizBridgePayload?.result
          ? `PREVIOUS ATTEMPT: ${root.state.lastQuizBridgePayload.result.score ?? "?"}% (${root.state.lastQuizBridgePayload.result.correctCount ?? "?"}/${questions.length}). Avoid [EXCLUDED] options and re-check uncertain questions.\n\n`
          : "";

      const userPrompt =
        (readingCtx ? `CONTEXT:\n"""\n${readingCtx.slice(0, 100000)}\n"""\n\n` : "") +
        note +
        `QUESTIONS:\n${qBlock}`;

      const rawAi = await root.callAi(
        [
          { role: "system", content: QUIZ_SYSTEM_PROMPT },
          { role: "user", content: userPrompt },
        ],
        0.1,
      );

      const parsed = root.parseJsonFromAi(rawAi);
      const arr = Array.isArray(parsed) ? parsed : parsed?.answers || [];
      const nextSelected = {};
      questions.forEach((q, idx) => {
        if (correctMap[q.id]?.length) {
          nextSelected[q.id] = correctMap[q.id];
          return;
        }
        const item = arr.find((x) => x?.questionId === q.id) || arr.find((x) => Number(x?.index) === q.index + 1) || arr[idx];
        if (item?.reason) reasonMap[q.id] = String(item.reason).trim();
        const letters = Array.isArray(item?.selectedLetters) ? item.selectedLetters : item?.choice ? [item.choice] : [];
        const wrongSet = wrongMap[q.id] || new Set();
        let optIds = letters
          .map((lt) => q.options.find((o) => o.letter === String(lt || "").trim().toUpperCase())?.id)
          .filter((id) => id && !wrongSet.has(id));
        if (optIds.length === 0) {
          const fallback = q.options.find((o) => !wrongSet.has(o.id));
          if (fallback) optIds = [fallback.id];
        }
        if (optIds.length > 0) nextSelected[q.id] = optIds;
      });
      selectedMap = nextSelected;
      renderQuizInspector(questions, selectedMap, correctMap, wrongMap, reasonMap, `Lượt ${attempt + 1}/${maxAttempts}`);

      const clicked = await autoClickQuizOptions(questions, selectedMap);
      root.updatePill(`Quiz: Selected ${clicked}/${questions.length}, submitting...`, "#38BDF8", "quiz");
      await root.sleep(300);

      root.state.lastQuizBridgePayload = null;
      const webSubmit = root.findPageButton(/^Nộp đáp án$|^Nộp bài$/i);
      if (webSubmit && clicked >= questions.length) {
        webSubmit.click();
      } else {
        const res = await root.apiFetch(`/v1/student/progress/lessons/${lessonId}/quiz`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            answers: questions.map((q) => ({ questionId: q.id, selectedOptionIds: selectedMap[q.id] || [] })),
          }),
        });
        const json = await res.json().catch(() => ({}));
        root.state.lastQuizBridgePayload = json?.data || json;
      }

      let outcome = "unknown";
      for (let w = 0; w < 15; w++) {
        if (root.state.lastQuizBridgePayload?.result) {
          recordQuizFeedback(root.state.lastQuizBridgePayload);
        }
        const completeBtn = root.findPageButton(/Hoàn thành bài học|Bài tiếp theo|Tiếp tục học|Học bài tiếp/i);
        if (completeBtn) {
          root.updatePill("Quiz passed 100%! Waiting 5s...", "#22C55E", "quiz");
          const go = await root.confirmNextLessonDelay();
          if (go) {
            const btnNow = root.findPageButton(/Hoàn thành bài học|Bài tiếp theo|Tiếp tục học|Học bài tiếp/i) || completeBtn;
            btnNow.click();
            await root.sleep(800);
            const nextLessonBtn = root.findPageButton(/Bài tiếp theo|Tiếp tục học|Học bài tiếp/i);
            if (nextLessonBtn) nextLessonBtn.click();
          }
          outcome = "passed";
          break;
        }
        const retryBtn = root.findPageButton(/^Làm lại$/i);
        if (retryBtn) {
          const score = root.state.lastQuizBridgePayload?.result?.score;
          const remLeft = root.state.lastQuizBridgePayload?.result?.remaining;
          attemptHistory.push({ score, picks: { ...selectedMap } });
          renderQuizInspector(questions, selectedMap, correctMap, wrongMap, reasonMap, `Lượt ${attempt + 1}: ${score ?? "?"}%`);

          // Sau 2 lần sai (hoặc chỉ còn 1 lượt cuối): tắt tự động và hỏi người dùng trước khi mất lượt cuối!
          if (attempt === 1 || remLeft === 1) {
            root.state.config.autoEnabled = false;
            await root.sendBg({ type: "LMS_BD_SAVE_CONFIG", patch: { autoEnabled: false } }).catch(() => {});
            root.updatePill(`Quiz failed twice (${score ?? "?"}%). Waiting for user...`, "#F59E0B", "quiz");

            const wrongItems = questions
              .filter((q) => !correctMap[q.id]?.length)
              .map((q) => {
                const wrongSet = wrongMap[q.id] || new Set();
                const knownWrongTexts = [...wrongSet]
                  .map((oid) => q.options.find((o) => o.id === oid)?.text)
                  .filter(Boolean);
                const histTexts = attemptHistory
                  .map((h, hi) => {
                    const txt = (h.picks[q.id] || [])
                      .map((oid) => q.options.find((o) => o.id === oid)?.text)
                      .filter(Boolean)
                      .join(" | ");
                    return txt ? `Lần ${hi + 1}: ${txt}` : "";
                  })
                  .filter(Boolean);

                return {
                  question: `Câu ${q.index + 1}: ${q.content}`,
                  wrongAnswer: knownWrongTexts.length
                    ? `Đáp án sai đã chọn: ${knownWrongTexts.join(" | ")}`
                    : `Các lựa chọn ở 2 lần trước: ${histTexts.join("  /  ")}`,
                  meta: wrongSet.size > 0 ? "Đã xác nhận sai từ server" : "Server không trả chi tiết từng câu, vui lòng đối chiếu lại",
                };
              });

            const choice = typeof root.showQuizGuardModal === "function"
              ? await root.showQuizGuardModal({
                  title: `Cảnh báo Quiz: Đã sai 2 lần liên tiếp (Điểm: ${score ?? "?"}%)`,
                  summary:
                    "Tự động chạy đã được TẮT để tránh bị khóa 30 phút nếu sai nốt lượt cuối (0/3). Bạn muốn tự làm hay cho AI thử nốt lượt cuối?",
                  wrongItems,
                })
              : "manual";

            if (choice !== "continue") {
              retryBtn.click();
              await root.sleep(500);
              root.updatePill("Paused after 2 fails — manual mode.", "#F59E0B", "quiz");
              return;
            }

            root.state.config.autoEnabled = true;
            await root.sendBg({ type: "LMS_BD_SAVE_CONFIG", patch: { autoEnabled: true } }).catch(() => {});
            retryBtn.click();
            await root.sleep(650);
            outcome = "retry";
          } else if (attempt < maxAttempts - 1) {
            root.updatePill(`Quiz ${score ?? "?"}%, retrying...`, "#F59E0B", "quiz");
            retryBtn.click();
            await root.sleep(650);
            outcome = "retry";
          } else {
            outcome = "failed";
          }
          break;
        }
        if (root.findPageButton(/^Đóng$/i) && root.state.lastQuizBridgePayload?.result?.passed === false) {
          outcome = "failed";
          break;
        }
        await root.sleep(350);
      }

      if (outcome === "passed") return;
      if (outcome !== "retry") {
        if (root.state.lastQuizBridgePayload?.result?.passed) {
          location.reload();
          return;
        }
        break;
      }
    }
    throw new Error("Quiz did not pass 100% or attempts exhausted.");
  };
})();
