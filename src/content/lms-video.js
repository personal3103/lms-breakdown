(function () {
  "use strict";

  const root = (window.__LMS_BD__ = window.__LMS_BD__ || {});
  if (root.__videoLoaded) return;
  root.__videoLoaded = true;

  function renderVideoInspector(rawQuestions, correctMap, wrongMap, pickedMap = {}) {
    if (typeof root.updateInspector !== "function") return;
    const items = rawQuestions.map((q, idx) => {
      const qid = q._id || q.id;
      const corrVal = correctMap[qid];
      const corrIds = Array.isArray(corrVal) ? corrVal : typeof corrVal === "string" ? [corrVal] : [];
      const pickedIds = pickedMap[qid] || [];
      const displayIds = corrIds.length ? corrIds : pickedIds;
      const optTexts = displayIds
        .map((oid) => (q.options || []).find((o) => (o._id || o.id) === oid))
        .filter(Boolean)
        .map((o) => root.stripHtml(o.content));
      const wrongCount = wrongMap[qid]?.size || 0;
      return {
        title: `Câu ${idx + 1}: ${root.stripHtml(q.content)}`,
        answer: corrVal
          ? optTexts.length
            ? `✅ ${optTexts.join(" | ")}`
            : "✅ Đã hoàn thành trước đó"
          : optTexts.length
            ? `→ Đang thử: ${optTexts.join(" | ")}`
            : "Đang chuẩn bị thử đáp án...",
        meta: wrongCount > 0 ? `Đã loại ${wrongCount} phương án sai` : "",
        tone: corrVal ? "ok" : "",
      };
    });
    root.updateInspector({ stage: "video", readingText: "", items });
  }

  async function postVideoProgressSafe(lessonId, body) {
    for (let retry = 0; retry < 3; retry++) {
      const res = await root.apiFetch(`/v1/student/progress/lessons/${lessonId}/video`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      if (res.status === 429) {
        const retryHdr = Number(res.headers.get("retry-after") || 0);
        const waitMs = Math.max(15000, Number(json?.retryAfterMs || 0), retryHdr * 1000);
        root.updatePill(`Video: Server giới hạn (429), chờ ${Math.ceil(waitMs / 1000)}s...`, "#F59E0B", "video");
        await root.sleep(waitMs);
        if (!root.state.config.autoEnabled) throw new Error("Paused by user during rate-limit wait.");
        continue;
      }
      return { res, json };
    }
    throw new Error("429 Too Many Requests from server.");
  }

  function buildVideoAnswerItems(rawQuestions, correctMap) {
    const items = [];
    for (const q of rawQuestions) {
      const qid = q._id || q.id;
      const corrVal = correctMap[qid];
      if (!Array.isArray(corrVal) || corrVal.length === 0) continue;
      const texts = corrVal
        .map((oid) => (q.options || []).find((o) => (o._id || o.id) === oid))
        .filter(Boolean)
        .map((o) => root.stripHtml(o.content));
      items.push({
        questionId: qid,
        questionText: root.stripHtml(q.content),
        type: q.type || "SINGLE_CHOICE",
        correctOptionIds: corrVal,
        correctOptionTexts: texts,
        passed: true,
      });
    }
    return items;
  }

  function buildNextMultiSubset(options, triedComboKeys) {
    const ids = options.map((o) => o._id || o.id).filter(Boolean);
    const n = ids.length;
    // Try pairs, then triples, etc. without any AI call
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

  root.runVideoStage = async function (lessonId, lesson, progress) {
    const vidProg = progress?.components?.video || {};
    const rawQuestions = (lesson?.video?.questions || [])
      .slice()
      .sort((a, b) => (a.timeInVideo || 0) - (b.timeInVideo || 0));
    const wrongMap = {};
    const correctMap = {};
    const triedMultiCombos = {};

    rawQuestions.forEach((q) => {
      const qid = q._id || q.id;
      wrongMap[qid] = new Set();
      triedMultiCombos[qid] = new Set();
    });

    (vidProg.correctQuestionIds || []).forEach((qid) => {
      if (qid && wrongMap[qid]) correctMap[qid] = true;
    });

    (vidProg.answers || []).forEach((a) => {
      const qid = a?.questionId;
      if (!qid || !wrongMap[qid]) return;
      const ids = Array.isArray(a.selectedOptionIds) ? a.selectedOptionIds : [a.selectedOptionIds];
      if (a.isCorrect === true && ids.length) correctMap[qid] = ids;
      else if (a.isCorrect === false) {
        if (ids.length === 1 && ids[0]) wrongMap[qid].add(ids[0]);
        else if (ids.length > 1) triedMultiCombos[qid].add(ids.join(","));
      }
    });

    renderVideoInspector(rawQuestions, correctMap, wrongMap);

    const enterVidState = await root.getVideoState?.(500).catch(() => null);
    root.logEvent?.("video_stage_enter", {
      done: Boolean(vidProg.done),
      watchPercent: vidProg.watchPercent ?? null,
      questionCount: rawQuestions.length,
      expectedVideoWatchTime: lesson?.expectedVideoWatchTime ?? null,
      vidState: enterVidState,
    });

    if (vidProg.done) {
      const harvested = buildVideoAnswerItems(rawQuestions, correctMap);
      if (harvested.length > 0) {
        await root.saveAnswersToBank?.("video", lessonId, lesson, harvested);
      }
      root.updatePill("Video already done, advancing...", "#22C55E", "video");
      let moved = false;
      for (let i = 0; i < 6; i++) {
        moved = await root.moveToNextStageOrLesson("video");
        if (moved && root.detectActiveStage() !== "video") break;
        await root.sleep(450);
      }
      if (!moved || root.detectActiveStage() === "video") {
        root.state.blockedStageKeys.add(`${lessonId}:video`);
      }
      return;
    }

    if (!progress?._id) {
      await root.apiFetch(`/v1/student/progress/lessons/${lessonId}/open`, { method: "POST" }).catch(() => {});
      await root.sleep(500);
    }

    // Lookup saved answers from Answer Bank before brute-force batch rounds
    const normalizedQuestions = rawQuestions.map((q) => ({
      id: q._id || q.id,
      content: root.stripHtml(q.content),
      options: (q.options || []).map((o) => ({
        id: o._id || o.id,
        text: root.stripHtml(o.content),
      })),
    }));
    const bankMatches =
      (await root.lookupAnswersFromBank?.("video", lessonId, lesson, normalizedQuestions)) || {};

    // Batch-retry answers directly against LMS /video API (NO AI needed, max ~4 POSTs total)
    let latestFinRes = null;
    let latestFinJson = null;
    const maxRounds = 10;

    for (let round = 0; round < maxRounds; round++) {
      if (!root.state.config.autoEnabled) return;
      const pending = rawQuestions.filter((q) => !correctMap[q._id || q.id]);
      if (pending.length === 0) break;

      const pickedMap = {};
      pending.forEach((q) => {
        const qid = q._id || q.id;
        const opts = q.options || [];
        if (round === 0 && bankMatches[qid]?.optionIds?.length) {
          const validFromBank = bankMatches[qid].optionIds.filter((id) => !wrongMap[qid].has(id));
          if (validFromBank.length > 0) {
            pickedMap[qid] = validFromBank;
            return;
          }
        }
        const nextSingle = opts.map((o) => o._id || o.id).find((id) => !wrongMap[qid].has(id));
        if (nextSingle && q.type !== "MULTIPLE_CHOICE") {
          pickedMap[qid] = [nextSingle];
        } else {
          const combo = buildNextMultiSubset(opts, triedMultiCombos[qid]);
          if (combo) pickedMap[qid] = combo;
          else if (nextSingle) pickedMap[qid] = [nextSingle];
        }
      });

      const batchAnswers = pending
        .filter((q) => pickedMap[q._id || q.id]?.length)
        .map((q) => ({ questionId: q._id || q.id, selectedOptionIds: pickedMap[q._id || q.id] }));

      if (batchAnswers.length === 0) break;

      renderVideoInspector(rawQuestions, correctMap, wrongMap, pickedMap);
      root.updatePill(`Video: Thử batch lượt ${round + 1} (${batchAnswers.length} câu)...`, "#38BDF8", "video");

      const { res, json } = await postVideoProgressSafe(lessonId, {
        answers: batchAnswers,
        watchPercent: 100,
      });
      latestFinRes = res;
      latestFinJson = json;

      const results = json?.data?.results || [];
      const correctIds = json?.data?.progress?.components?.video?.correctQuestionIds || [];
      pending.forEach((q) => {
        const qid = q._id || q.id;
        const r = results.find((x) => x.questionId === qid);
        if (r?.isCorrect === true || correctIds.includes(qid)) {
          correctMap[qid] = pickedMap[qid];
        } else {
          const sent = pickedMap[qid] || [];
          if (sent.length === 1) wrongMap[qid].add(sent[0]);
        }
      });
      renderVideoInspector(rawQuestions, correctMap, wrongMap);

      const roundVid = json?.data?.progress?.components?.video || {};
      root.logEvent?.("video_batch_round", {
        round: round + 1,
        sentCount: batchAnswers.length,
        status: res?.status ?? null,
        done: Boolean(roundVid.done),
        watchPercent: roundVid.watchPercent ?? null,
        correctCount: correctIds.length,
      });

      if (json?.data?.progress?.components?.video?.done) {
        break;
      }
      await root.sleep(1800);
    }

    const solvedItems = buildVideoAnswerItems(rawQuestions, correctMap);
    if (solvedItems.length > 0) {
      await root.saveAnswersToBank?.("video", lessonId, lesson, solvedItems);
    }

    let finRes = latestFinRes;
    let finJson = latestFinJson;
    let finVid = finJson?.data?.progress?.components?.video || {};

    if (!finVid.done) {
      await root.sleep(1200);
      root.updatePill("Video: Chốt Video Done (100%)...", "#38BDF8", "video");
      ({ res: finRes, json: finJson } = await postVideoProgressSafe(lessonId, {
        answers: [],
        watchPercent: 100,
      }));
      finVid = finJson?.data?.progress?.components?.video || {};
    }

    const expectedSec = Number(lesson?.expectedVideoWatchTime || 0);
    const startedAtKey = `lms_bd_vid_start_${lessonId}`;
    let startedAt = Number(sessionStorage.getItem(startedAtKey) || 0);
    if (!startedAt) {
      startedAt = Date.now();
      try {
        sessionStorage.setItem(startedAtKey, String(startedAt));
      } catch {}
    }

    let vidState = await root.getVideoState?.(800).catch(() => null);
    let duration = Number(vidState?.duration || lesson?.video?.duration || lesson?.duration || 0);
    let quarterSec = duration > 0 ? Math.ceil(duration / 4) : 0;
    let maxWaitSec = Math.min(600, Math.max(expectedSec, quarterSec, 60) + 60);
    let flushed30s = false;

    while (!finVid.done && root.state.config.autoEnabled) {
      if ((finVid.correctQuestionIds || []).length < rawQuestions.length) {
        break;
      }

      if (!duration) {
        vidState = await root.getVideoState?.(600).catch(() => null);
        if (vidState?.duration > 0) {
          duration = Number(vidState.duration);
          quarterSec = duration > 0 ? Math.ceil(duration / 4) : 0;
          maxWaitSec = Math.min(600, Math.max(expectedSec, quarterSec, 60) + 60);
        }
      }

      const elapsedSec = Math.floor((Date.now() - startedAt) / 1000);
      if (elapsedSec >= maxWaitSec) {
        break;
      }

      const targetSec = Math.max(expectedSec, quarterSec, 60);
      root.logEvent?.("video_wait_tick", {
        elapsedSec,
        targetSec,
        done: Boolean(finVid.done),
        watchPercent: finVid.watchPercent ?? null,
        correctCount: (finVid.correctQuestionIds || []).length,
        videoDuration: duration,
      });
      if (!flushed30s && elapsedSec >= 30) {
        flushed30s = true;
        root.logFlush?.("video_waiting_30s");
      }

      root.updatePill(
        `Video: Đã pass ${rawQuestions.length}/${rawQuestions.length} câu — chờ server duyệt (${elapsedSec}s/${targetSec}s)...`,
        "#F59E0B",
        "video",
      );

      const waitMs = elapsedSec >= Math.max(0, targetSec - 20) ? 5000 : 10000;
      await root.sleep(waitMs);
      if (!root.state.config.autoEnabled) return;

      ({ res: finRes, json: finJson } = await postVideoProgressSafe(lessonId, {
        answers: [],
        watchPercent: 100,
      }));
      finVid = finJson?.data?.progress?.components?.video || {};
    }

    const videoDone = Boolean(finVid.done);
    const finalWp = finVid.watchPercent ?? "-";
    const corrCount = (finVid.correctQuestionIds || []).length;
    console.log(
      `[LMS Breakdown] Chốt Video Done (answers: []): status ${finRes?.status} | videoDone: ${videoDone} | watchPercent: ${finalWp} | correct: ${corrCount}/${rawQuestions.length} | expectedWatch: ${expectedSec}`,
      finJson,
    );

    if (finRes?.ok && videoDone) {
      const moved = await root.moveToNextStageOrLesson("video");
      if (moved && root.detectActiveStage() !== "video") {
        return;
      }
      const reloadCntKey = `lms_bd_vid_reload_cnt_${lessonId}`;
      const reloadCnt = Number(sessionStorage.getItem(reloadCntKey) || 0);
      if (reloadCnt < 2) {
        sessionStorage.setItem(reloadCntKey, String(reloadCnt + 1));
        root.updatePill(`Video done (${finRes.status} | ${finalWp}%), đang tự chuyển chặng...`, "#22C55E", "video");
        await root.logFlush?.("video_done_before_reload");
        await root.sleep(500);
        location.reload();
        return;
      }
      root.state.blockedStageKeys.add(`${lessonId}:video`);
    } else {
      throw new Error(
        `Video finalize failed (status=${finRes?.status ?? "-"}, done=${videoDone}, wp=${finalWp}, correct=${corrCount}/${rawQuestions.length}, msg=${finJson?.message || "-"}).`,
      );
    }
  };
})();
