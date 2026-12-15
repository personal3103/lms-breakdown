(function () {
  "use strict";

  const root = (window.__LMS_BD__ = window.__LMS_BD__ || {});
  if (root.__quizLoaded) return;
  root.__quizLoaded = true;

  const QUIZ_SYSTEM_PROMPT = `Solve technical multiple-choice questions using the lesson context when provided.
Rules:
- Analyze code, commands, and requirements carefully before choosing.
- SINGLE_CHOICE: pick 1 letter (["A"]). MULTIPLE_CHOICE: pick all correct letters (["A","C"]).
- Never pick options marked [EXCLUDED]. Assign "confidence" (0-100 integer) for each answer. Write "reason" in concise English (<= 1 sentence).
- Return ONLY valid JSON: {"answers":[{"index":1,"questionId":"<id>","confidence":95,"reason":"<brief English reason>","selectedLetters":["A"]}]}`;

  const QUIZ_RETRY_SYSTEM_PROMPT = `You are in post-submission review mode after a failed attempt. Strictly cross-check every question against the reading context, Reading/Video official explanations, and previous submission history. Enforce the exact correct/incorrect count constraints from each prior attempt to eliminate invalid combinations.
Rules:
- SINGLE_CHOICE: pick 1 letter (["A"]). MULTIPLE_CHOICE: pick all correct letters (["A","C"]).
- Never pick options marked [EXCLUDED] or [LOCKED] mismatches. Assign "confidence" (0-100 integer). Write "reason" in concise English (<= 1 sentence).
- Return ONLY valid JSON: {"answers":[{"index":1,"questionId":"<id>","confidence":90,"reason":"<brief English reason>","selectedLetters":["A"]}]}`;

  root.buildEnrichedQuizContext = function (lesson, progress, readingCtx = "") {
    const parts = [];
    if (readingCtx && String(readingCtx).trim()) {
      parts.push(String(readingCtx).trim());
    }

    const rdQs = lesson?.reading?.questions || lesson?.readingQuestions || [];
    const rdLines = [];
    rdQs.forEach((q, idx) => {
      const qText = root.stripHtml(q?.content || "");
      const hint = root.stripHtml(q?.options?.[0]?.content || "");
      if (qText && hint) {
        rdLines.push(`- Q${idx + 1}: ${qText}\n  Official Answer/Rubric: ${hint}`);
      }
    });
    if (rdLines.length > 0) {
      parts.push(`READING OFFICIAL ANSWERS & RUBRICS:\n${rdLines.join("\n")}`);
    }

    const vidAnswers = progress?.components?.video?.answers || [];
    const correctVidMap = new Map();
    vidAnswers.forEach((a) => {
      if (a?.questionId && a.isCorrect === true && Array.isArray(a.selectedOptionIds) && a.selectedOptionIds.length > 0) {
        correctVidMap.set(a.questionId, a.selectedOptionIds);
      }
    });
    const vidQs = lesson?.video?.questions || [];
    const vidLines = [];
    vidQs.forEach((q, idx) => {
      const qid = q?._id || q?.id;
      const corrIds = correctVidMap.get(qid);
      if (!corrIds) return;
      const optTexts = corrIds
        .map((oid) => (q.options || []).find((o) => (o._id || o.id) === oid))
        .filter(Boolean)
        .map((o) => root.stripHtml(o.content));
      if (optTexts.length > 0) {
        vidLines.push(`- Q${idx + 1}: ${root.stripHtml(q.content)}\n  Verified Answer: ${optTexts.join(" | ")}`);
      }
    });
    if (vidLines.length > 0) {
      parts.push(`VERIFIED VIDEO Q&A:\n${vidLines.join("\n")}`);
    }

    return parts.join("\n\n").trim();
  };

  root.serializeSelectionSignature = function (questions, selMap) {
    return (questions || [])
      .map((q) => {
        const ids = Array.isArray(selMap?.[q.id]) ? [...selMap[q.id]].sort().join(",") : "";
        return `${q.id}:${ids}`;
      })
      .join("|");
  };

  root.createQuizEliminator = function (questions) {
    const attemptHistory = [];
    const submittedSignatures = new Set();
    const blacklistedMap = {};
    const lockedMap = {};
    const confidenceMap = {};
    let swapState = null;

    questions.forEach((q) => {
      blacklistedMap[q.id] = new Set();
    });

    const getChosenDisplay = (q, ids) => {
      const list = Array.isArray(ids) ? ids : [];
      const firstId = list[0] || "";
      const letters = list
        .map((oid) => q.options.find((o) => o.id === oid)?.letter || "?")
        .join(",");
      const texts = list
        .map((oid) => q.options.find((o) => o.id === oid)?.text || oid)
        .join(" | ");
      return {
        questionId: q.id,
        questionText: q.content,
        chosenLetter: letters || "?",
        chosenOptionId: firstId,
        chosenOptionIds: list,
        chosenText: texts,
      };
    };

    const setConfidences = (arr) => {
      if (!Array.isArray(arr)) return;
      questions.forEach((q, idx) => {
        const item =
          arr.find((x) => x?.questionId === q.id) ||
          arr.find((x) => Number(x?.index) === q.index + 1) ||
          arr[idx];
        const conf = Number(item?.confidence);
        if (Number.isFinite(conf)) {
          confidenceMap[q.id] = Math.max(0, Math.min(100, conf));
        }
      });
    };

    const applyResult = (result, lastSelectedMap) => {
      const totalCount = Number(result?.totalCount ?? questions.length) || questions.length;
      const rawCorrect = result?.correctCount;
      const correctCount =
        rawCorrect !== undefined && rawCorrect !== null && Number.isFinite(Number(rawCorrect))
          ? Number(rawCorrect)
          : NaN;

      const choices = questions.map((q) => getChosenDisplay(q, lastSelectedMap[q.id] || []));
      attemptHistory.push({
        attemptNumber: attemptHistory.length + 1,
        score: result?.score,
        correctCount,
        totalCount,
        picks: { ...lastSelectedMap },
        choices,
      });

      if (!Number.isFinite(correctCount)) return;

      // Case A: 0 correct -> blacklist all chosen options
      if (correctCount === 0) {
        questions.forEach((q) => {
          const picked = lastSelectedMap[q.id] || [];
          picked.forEach((oid) => blacklistedMap[q.id].add(oid));
        });
        swapState = null;
        return;
      }

      // Case B active follow-up
      if (swapState && swapState.targetQid) {
        const tQid = swapState.targetQid;
        if (correctCount === totalCount - 2) {
          // Swapping targetQid lowered score -> oldIds was CORRECT! Lock oldIds, blacklist newIds, move cursor.
          lockedMap[tQid] = [...swapState.oldIds];
          (swapState.newIds || []).forEach((oid) => blacklistedMap[tQid].add(oid));
          (swapState.oldIds || []).forEach((oid) => blacklistedMap[tQid].delete(oid));
          swapState.cursor += 1;
          swapState.targetQid = null;
        } else if (correctCount === totalCount - 1) {
          // Score stayed totalCount - 1 -> targetQid is the 1 wrong question, both oldIds and newIds are wrong!
          (swapState.oldIds || []).forEach((oid) => blacklistedMap[tQid].add(oid));
          (swapState.newIds || []).forEach((oid) => blacklistedMap[tQid].add(oid));
          questions.forEach((q) => {
            if (q.id !== tQid && !lockedMap[q.id]?.length && swapState.baseSelected[q.id]?.length) {
              lockedMap[q.id] = [...swapState.baseSelected[q.id]];
            }
          });
        } else if (correctCount >= totalCount) {
          swapState = null;
        }
        return;
      }

      // Case B init: correctCount === totalCount - 1
      if (!swapState && totalCount > 1 && correctCount === totalCount - 1) {
        const order = questions
          .filter((q) => !(lockedMap[q.id]?.length))
          .slice()
          .sort((a, b) => (confidenceMap[a.id] ?? 50) - (confidenceMap[b.id] ?? 50))
          .map((q) => q.id);
        swapState = {
          baseSelected: { ...lastSelectedMap },
          order,
          cursor: 0,
          targetQid: null,
          oldIds: null,
          newIds: null,
        };
      }
    };

    const buildNextSwapSelection = () => {
      if (!swapState) return null;
      for (let i = swapState.cursor; i < swapState.order.length; i++) {
        const qid = swapState.order[i];
        if (lockedMap[qid]?.length) continue;
        const q = questions.find((x) => x.id === qid);
        if (!q) continue;
        const oldIds = swapState.baseSelected[qid] || [];
        const oldSet = new Set(oldIds);
        const bl = blacklistedMap[qid] || new Set();
        const candidate = q.options.find((o) => !bl.has(o.id) && !oldSet.has(o.id));
        if (!candidate) continue;
        const newIds = [candidate.id];
        swapState.cursor = i;
        swapState.targetQid = qid;
        swapState.oldIds = oldIds;
        swapState.newIds = newIds;

        const nextSel = {};
        questions.forEach((qq) => {
          if (lockedMap[qq.id]?.length) {
            nextSel[qq.id] = [...lockedMap[qq.id]];
          } else if (qq.id === qid) {
            nextSel[qq.id] = newIds;
          } else {
            nextSel[qq.id] = [...(swapState.baseSelected[qq.id] || [])];
          }
        });
        return { selectedMap: nextSel, targetQid: qid, oldIds, newIds };
      }
      return null;
    };

    const buildHistoryPromptBlock = () => {
      if (attemptHistory.length === 0) return "";
      const lines = ["PREVIOUS SUBMISSION HISTORY:"];
      attemptHistory.forEach((att) => {
        const kStr = Number.isFinite(att.correctCount) ? `${att.correctCount}/${att.totalCount}` : `${att.score ?? "?"}%`;
        const wrongCount = Number.isFinite(att.correctCount) ? att.totalCount - att.correctCount : "?";
        lines.push(
          `- Attempt ${att.attemptNumber}: Scored ${kStr} correct (Among the ${att.totalCount} choices below, ${
            Number.isFinite(att.correctCount)
              ? `exactly ${att.correctCount} are correct and ${wrongCount} are incorrect`
              : "some are incorrect"
          }):`,
        );
        att.choices.forEach((c, idx) => {
          lines.push(`  + Question ${idx + 1}: Selected [${c.chosenLetter}] "${c.chosenText}"`);
        });
      });

      const last = attemptHistory[attemptHistory.length - 1];
      const delta = Number.isFinite(last.correctCount) ? last.totalCount - last.correctCount : null;
      lines.push("");
      lines.push("MANDATORY REQUIREMENTS:");
      lines.push("1. Identify which previous answers directly contradict the lesson materials.");
      if (delta !== null && Number.isFinite(last.correctCount)) {
        lines.push(
          `2. The new answer combination must differ from Attempt ${last.attemptNumber} by roughly ${delta} question(s) (keep the ~${last.correctCount} most certain answers, fix the ${delta} wrong ones).`,
        );
      } else {
        lines.push("2. Re-evaluate uncertain questions carefully and avoid [EXCLUDED] options.");
      }
      lines.push("3. Do not repeat any exact combination submitted in previous attempts.");
      return lines.join("\n");
    };

    const ensureUnique = (selMap) => {
      const next = { ...selMap };
      let guard = 0;
      while (submittedSignatures.has(root.serializeSelectionSignature(questions, next)) && guard < 20) {
        guard++;
        const sortedUnlocked = questions
          .filter((q) => !(lockedMap[q.id]?.length))
          .slice()
          .sort((a, b) => (confidenceMap[a.id] ?? 50) - (confidenceMap[b.id] ?? 50));

        let changed = false;
        for (const q of sortedUnlocked) {
          const curSet = new Set(next[q.id] || []);
          const bl = blacklistedMap[q.id] || new Set();
          const alt = q.options.find((o) => !bl.has(o.id) && !curSet.has(o.id));
          if (alt) {
            next[q.id] = [alt.id];
            changed = true;
            break;
          }
        }
        if (!changed) break;
      }
      return next;
    };

    const recordSubmitted = (selMap) => {
      submittedSignatures.add(root.serializeSelectionSignature(questions, selMap));
    };

    return {
      attemptHistory,
      blacklistedMap,
      lockedMap,
      confidenceMap,
      hasSwapState: () => Boolean(swapState),
      setConfidences,
      applyResult,
      buildNextSwapSelection,
      buildHistoryPromptBlock,
      ensureUnique,
      recordSubmitted,
    };
  };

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

  function buildQuizAnswerItems(questions, mapObj) {
    const items = [];
    for (const q of questions) {
      const ids = mapObj[q.id];
      if (!Array.isArray(ids) || ids.length === 0) continue;
      const texts = ids
        .map((oid) => q.options.find((o) => o.id === oid)?.text)
        .filter(Boolean);
      items.push({
        questionId: q.id,
        questionText: q.content,
        type: q.type || "SINGLE_CHOICE",
        correctOptionIds: ids,
        correctOptionTexts: texts,
        passed: true,
      });
    }
    return items;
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
    const quizId = lesson?.quizId || lesson?.quiz?._id || lesson?.quiz?.id;
    if (progress?.components?.quiz?.done) {
      const latest = progress?.components?.quiz?.latestAnswers;
      if (quizId && Array.isArray(latest) && latest.length > 0) {
        try {
          const qRes = await root.apiFetch(`/v1/student/quizzes/${quizId}`);
          if (qRes.ok) {
            const qJson = await qRes.json();
            const qData = qJson?.data || qJson || {};
            const qs = (qData.questions || []).map((q, idx) => ({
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
            const savedMap = {};
            latest.forEach((a) => {
              const qid = a?.questionId;
              const ids = Array.isArray(a?.selectedOptionIds) ? a.selectedOptionIds : [];
              if (qid && ids.length > 0) savedMap[qid] = ids;
            });
            const items = buildQuizAnswerItems(qs, savedMap);
            if (items.length > 0) {
              await root.saveAnswersToBank?.("quiz", lessonId, lesson, items, quizId);
            }
          }
        } catch {}
      }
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

    const quizIdNow = quizId;
    if (!quizIdNow) {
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
    const enrichedCtx = root.buildEnrichedQuizContext(lesson, progress, readingCtx);
    const correctMap = {};
    const wrongMap = {};
    const reasonMap = {};
    const eliminator = root.createQuizEliminator(questions);
    const attemptHistory = eliminator.attemptHistory;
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
      const bankSelected = {};
      if (attempt === 0) {
        const bankMatches = (await root.lookupAnswersFromBank?.("quiz", lessonId, lesson, pending)) || {};
        pending.forEach((q) => {
          const matchedIds = bankMatches[q.id]?.optionIds || [];
          const wrongSet = wrongMap[q.id] || new Set();
          const blSet = eliminator.blacklistedMap[q.id] || new Set();
          const validIds = matchedIds.filter((id) => !wrongSet.has(id) && !blSet.has(id));
          if (validIds.length > 0) {
            bankSelected[q.id] = validIds;
            reasonMap[q.id] = `Đã lưu trong kho đáp án (${bankMatches[q.id].source || "bank"})`;
          }
        });
      }

      const swapPick = attempt > 0 ? eliminator.buildNextSwapSelection() : null;
      let nextSelected = {};

      if (swapPick) {
        nextSelected = swapPick.selectedMap;
        reasonMap[swapPick.targetQid] = "Loại trừ đơn (Case B: đổi 1 câu thấp tin cậy nhất)";
        root.updatePill(`Quiz: Đang đổi thử câu nghi ngờ (lượt ${attempt + 1})...`, "#38BDF8", "quiz");
      } else {
        const aiPending = pending.filter((q) => !(bankSelected[q.id]?.length) && !(eliminator.lockedMap[q.id]?.length));
        let arr = [];
        if (aiPending.length > 0) {
          root.updatePill(`Quiz: Calling AI (${aiPending.length} Qs, try ${attempt + 1})...`, "#38BDF8", "quiz");

          const qBlock = aiPending
            .map((q) => {
              const wrongSet = wrongMap[q.id] || new Set();
              const blSet = eliminator.blacklistedMap[q.id] || new Set();
              const opts = q.options
                .map((o) => `  ${o.letter}. ${o.text}${wrongSet.has(o.id) || blSet.has(o.id) ? " [EXCLUDED]" : ""}`)
                .join("\n");
              const prevChosen = selectedMap[q.id]?.length
                ? `\nPrevious pick: ${selectedMap[q.id].map((oid) => q.options.find((o) => o.id === oid)?.letter || oid).join(", ")}`
                : "";
              return `Q${q.index + 1} (id:"${q.id}", type:"${q.type}"): ${q.content}\n${opts}${prevChosen}`;
            })
            .join("\n\n");

          const historyBlock = attempt > 0 ? eliminator.buildHistoryPromptBlock() : "";
          const note = historyBlock ? `${historyBlock}\n\n` : "";

          const userPrompt =
            (enrichedCtx ? `CONTEXT:\n"""\n${enrichedCtx.slice(0, 100000)}\n"""\n\n` : "") +
            note +
            `QUESTIONS:\n${qBlock}`;

          const rawAi = await root.callAi(
            [
              { role: "system", content: attempt > 0 ? QUIZ_RETRY_SYSTEM_PROMPT : QUIZ_SYSTEM_PROMPT },
              { role: "user", content: userPrompt },
            ],
            0.1,
          );

          const parsed = root.parseJsonFromAi(rawAi);
          arr = Array.isArray(parsed) ? parsed : parsed?.answers || [];
          eliminator.setConfidences(arr);
        } else {
          root.updatePill(`Quiz: Dùng đáp án đã lưu (0 AI), đang chọn ${pending.length} câu...`, "#22C55E", "quiz");
        }

        questions.forEach((q) => {
          if (correctMap[q.id]?.length) {
            nextSelected[q.id] = correctMap[q.id];
            return;
          }
          if (eliminator.lockedMap[q.id]?.length) {
            nextSelected[q.id] = eliminator.lockedMap[q.id];
            return;
          }
          if (bankSelected[q.id]?.length) {
            nextSelected[q.id] = bankSelected[q.id];
            return;
          }
          const aiIdx = aiPending.findIndex((x) => x.id === q.id);
          const item =
            arr.find((x) => x?.questionId === q.id) ||
            arr.find((x) => Number(x?.index) === q.index + 1) ||
            (aiIdx >= 0 ? arr[aiIdx] : null);
          if (item?.reason) reasonMap[q.id] = String(item.reason).trim();
          const letters = Array.isArray(item?.selectedLetters) ? item.selectedLetters : item?.choice ? [item.choice] : [];
          const wrongSet = wrongMap[q.id] || new Set();
          const blSet = eliminator.blacklistedMap[q.id] || new Set();
          let optIds = letters
            .map((lt) => q.options.find((o) => o.letter === String(lt || "").trim().toUpperCase())?.id)
            .filter((id) => id && !wrongSet.has(id) && !blSet.has(id));
          if (optIds.length === 0) {
            const fallback = q.options.find((o) => !wrongSet.has(o.id) && !blSet.has(o.id)) || q.options.find((o) => !wrongSet.has(o.id));
            if (fallback) optIds = [fallback.id];
          }
          if (optIds.length > 0) nextSelected[q.id] = optIds;
        });
      }

      selectedMap = eliminator.ensureUnique(nextSelected);
      eliminator.recordSubmitted(selectedMap);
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
          const partialItems = buildQuizAnswerItems(questions, correctMap);
          if (partialItems.length > 0) {
            await root.saveAnswersToBank?.("quiz", lessonId, lesson, partialItems, quizId);
          }
        }
        const completeBtn = root.findPageButton(/Hoàn thành bài học|Bài tiếp theo|Tiếp tục học|Học bài tiếp/i);
        if (completeBtn) {
          const passedItems = buildQuizAnswerItems(questions, selectedMap);
          if (passedItems.length > 0) {
            await root.saveAnswersToBank?.("quiz", lessonId, lesson, passedItems, quizId);
          }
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
          const resObj = root.state.lastQuizBridgePayload?.result || {};
          const score = resObj.score;
          const remLeft =
            root.state.lastQuizBridgePayload?.attempt?.remaining ??
            resObj.remaining;
          eliminator.applyResult(resObj, selectedMap);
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
          const passedItems = buildQuizAnswerItems(questions, selectedMap);
          if (passedItems.length > 0) {
            await root.saveAnswersToBank?.("quiz", lessonId, lesson, passedItems, quizId);
          }
          location.reload();
          return;
        }
        break;
      }
    }
    throw new Error("Quiz did not pass 100% or attempts exhausted.");
  };
})();
