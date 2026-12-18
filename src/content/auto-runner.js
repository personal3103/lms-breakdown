(function () {
  "use strict";

  const root = (window.__LMS_BD__ = window.__LMS_BD__ || {});
  if (root.__runnerLoaded) return;
  root.__runnerLoaded = true;

  window.addEventListener("message", (ev) => {
    if (ev.source !== window) return;
    if (ev.data?.source === "LMS_BD_PAGE_BRIDGE") {
      if (ev.data.url?.includes("/quiz")) {
        root.state.lastQuizBridgePayload = ev.data.payload?.data || ev.data.payload || null;
      } else if (ev.data.url?.includes("/reading")) {
        root.state.lastReadingBridge = {
          status: ev.data.status,
          payload: ev.data.payload?.data || ev.data.payload || null,
          ts: Date.now(),
        };
      }
    } else if (ev.data?.source === "LMS_BD_FORCE_RUN") {
      root.state.pausedByError = false;
      root.state.blockedStageKeys.clear();
      root.state.lastStageKey = "";
      root.tick();
    } else if (ev.data?.source === "LMS_BD_API_LOG") {
      const lessonId = root.getLessonId();
      if (lessonId && ev.data.entry) {
        root
          .sendBg({
            type: "LMS_BD_LOG_APPEND",
            lessonId,
            kind: "api",
            entry: ev.data.entry,
          })
          .catch(() => {});
      }
    } else if (ev.data?.source === "LMS_BD_BRIDGE_EVENT") {
      const lessonId = root.getLessonId();
      if (lessonId && ev.data.entry) {
        root
          .sendBg({
            type: "LMS_BD_LOG_APPEND",
            lessonId,
            kind: "event",
            entry: ev.data.entry,
          })
          .catch(() => {});
      }
    } else if (ev.data?.source === "LMS_BD_EXPORT_LOG_NOW") {
      (async () => {
        await root.logInit?.();
        await root.logFlush?.("before_batch_export");
        const result = await root.sendBg({ type: "LMS_BD_LOG_EXPORT_ALL" }).catch((e) => ({
          ok: false,
          error: e.message,
        }));
        window.postMessage({ source: "LMS_BD_EXPORT_LOG_RESULT", result }, "*");
      })();
    } else if (ev.data?.source === "LMS_BD_START_SCAN") {
      root.runAnswerScanner?.(ev.data.mode || "course");
    } else if (ev.data?.source === "LMS_BD_STOP_SCAN") {
      root.stopAnswerScanner?.();
    } else if (ev.data?.source === "LMS_BD_SCAN_ASSIGNMENT") {
      root.runAssignmentScanner?.();
    } else if (ev.data?.source === "LMS_BD_STOP_ASSIGNMENT_SCAN") {
      root.stopAssignmentScanner?.();
    }
  });

  async function tick() {
    const st = root.state;
    if (st.isRunning || st.pausedByError) return;

    const lessonId = root.getLessonId();
    if (typeof root.syncInspectorVisibility === "function") {
      root.syncInspectorVisibility();
    }
    if (!lessonId) {
      if (root.pill) root.pill.style.display = "none";
      return;
    }

    if (!st.config.autoEnabled) {
      root.updatePill("Đang tạm dừng", "#94A3B8");
      return;
    }

    const stage = root.detectActiveStage();
    if (!stage) return;

    const stageKey = `${lessonId}:${stage}`;
    if (st.blockedStageKeys.has(stageKey) || stageKey === st.lastStageKey) return;

    st.isRunning = true;
    st.lastStageKey = stageKey;

    try {
      const res = await root.apiFetch(`/v1/student/progress/lessons/${lessonId}`);
      if (!res.ok) throw new Error(`HTTP ${res.status} khi tải tiến độ bài học`);
      const json = await res.json();
      const lesson = json?.data?.lesson || {};
      const progress = json?.data?.progress || {};

      await root.logInit?.(lesson, progress);
      root.logEvent?.("stage_start", { stage });

      if (stage === "video" && typeof root.runVideoStage === "function") {
        await root.runVideoStage(lessonId, lesson, progress);
      } else if (stage === "read" && typeof root.runReadingStage === "function") {
        await root.runReadingStage(lessonId, lesson, progress);
      } else if (stage === "quiz" && typeof root.runQuizStage === "function") {
        await root.runQuizStage(lessonId, lesson, progress);
      }
      root.logEvent?.("stage_end", { stage });
      await root.logFlush?.(`stage_end_${stage}`);
    } catch (e) {
      st.pausedByError = true;
      root.logError?.(stage, e);
      await root.logFlush?.(`error_${stage}`);
      root.updatePill(`Lỗi: ${e.message}`, "#EF4444", stage);
    } finally {
      st.isRunning = false;
    }
  }

  root.tick = tick;

  async function init() {
    const resp = await root.sendBg({ type: "LMS_BD_GET_CONFIG" }).catch(() => null);
    if (resp?.ok && resp.config) {
      root.state.config = { ...root.state.config, ...resp.config };
    }
    root.state.configLoaded = true;
    root.syncUnlockSeekFlag?.(root.state.config.unlockVideoSeek !== false);

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      for (const [k, v] of Object.entries(changes)) {
        if (k !== "lms_bd_answer_bank_v1") root.state.config[k] = v.newValue;
      }
      if (changes.pinnedUI && root.pill) {
        root.pill.style.display = root.getLessonId() && !root.state.config.pinnedUI ? "flex" : "none";
      }
      if (changes.unlockVideoSeek) {
        root.syncUnlockSeekFlag?.(changes.unlockVideoSeek.newValue !== false);
      }
      if (changes.autoEnabled?.newValue === true) {
        root.state.pausedByError = false;
        root.state.blockedStageKeys.clear();
        root.state.lastStageKey = "";
        tick();
      }
    });

    setInterval(tick, 2000);
    setTimeout(tick, 900);
  }

  init();
})();
