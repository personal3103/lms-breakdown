"use strict";

const DEFAULT_CONFIG = {
  baseUrl: "http://localhost:20128/v1",
  apiKey: "sk-78bf283787fcd71a-imb7zq-b316a97a",
  model: "",
  models: [],
  autoEnabled: true,
  autoCors: true,
  unlockVideoSeek: true,
  debugLogEnabled: true,
  pinnedUI: false,
  pinnedCollapsed: false,
  pinnedPos: null,
  inspectorOpen: true,
  inspectorPos: null,
};

function normalizeBaseUrl(url) {
  return String(url || DEFAULT_CONFIG.baseUrl).trim().replace(/\/+$/, "");
}

async function getConfig() {
  const stored = await chrome.storage.local.get(DEFAULT_CONFIG);
  return { ...DEFAULT_CONFIG, ...stored };
}

async function saveConfig(patch) {
  const current = await getConfig();
  const next = { ...current, ...patch };
  await chrome.storage.local.set(next);
  return next;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (err?.name === "AbortError") {
      throw new Error(`9Router connection timeout (${Math.round(timeoutMs / 1000)}s). Ensure 9Router is running.`);
    }
    if (err?.name === "TypeError" || /failed to fetch/i.test(err?.message || "")) {
      throw new Error(`Không kết nối được 9Router (${url}). Hãy kiểm tra 9Router đã chạy chưa.`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function parseChatText(rawText) {
  const trimmed = (rawText || "").trim();
  if (!trimmed) return { text: "", error: "Empty response from 9Router" };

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
    return { text: json?.choices?.[0]?.message?.content?.trim() || "", error: null };
  } catch {
    return { text: "", error: `Invalid JSON: ${trimmed.slice(0, 160)}` };
  }
}

async function syncModels(overrideCfg = null) {
  const cfg = overrideCfg ? { ...(await getConfig()), ...overrideCfg } : await getConfig();
  const base = normalizeBaseUrl(cfg.baseUrl);
  const headers = {};
  if (cfg.apiKey && cfg.apiKey.trim()) {
    headers.Authorization = `Bearer ${cfg.apiKey.trim()}`;
  }

  const res = await fetchWithTimeout(`${base}/models`, { method: "GET", headers }, 12000);
  const raw = await res.text();
  let json = {};
  try {
    json = JSON.parse(raw);
  } catch {
    throw new Error(`Invalid /models response (HTTP ${res.status})`);
  }
  if (!res.ok) {
    throw new Error(json?.error?.message || `9Router HTTP ${res.status}`);
  }

  const list = (json?.data || []).filter((m) => m && m.id);
  list.sort((a, b) => (b.owned_by === "combo" ? 1 : 0) - (a.owned_by === "combo" ? 1 : 0));

  let selectedModel = cfg.model;
  if (list.length > 0 && (!selectedModel || !list.some((m) => m.id === selectedModel))) {
    selectedModel = list[0].id;
  }

  const models = list.map((m) => ({ id: m.id, owned_by: m.owned_by || "" }));
  await saveConfig({ ...cfg, baseUrl: base, models, model: selectedModel });
  return { models, selectedModel };
}

async function callChatCompletion(messages, temperature = 0.2) {
  let cfg = await getConfig();
  if (!cfg.autoCors) throw new Error("Auto CORS bridge is disabled in LMS Breakdown.");
  if (!cfg.apiKey || !cfg.apiKey.trim()) throw new Error("Không có đáp án trong kho và chưa nhập API Key 9Router (tùy chọn) — hãy chạy Quét đáp án hoặc nhập API Key để AI trả lời câu mới.");
  if (!cfg.model) {
    const synced = await syncModels();
    cfg = await getConfig();
    if (!synced.selectedModel) {
      throw new Error("No available combo/model found on 9Router.");
    }
  }

  const sendReq = async (modelId) => {
    const base = normalizeBaseUrl(cfg.baseUrl);
    const res = await fetchWithTimeout(
      `${base}/chat/completions`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.apiKey.trim()}`,
        },
        body: JSON.stringify({
          model: modelId,
          stream: false,
          temperature,
          messages,
        }),
      },
      90000,
    );
    const raw = await res.text();
    return { res, parsed: parseChatText(raw) };
  };

  let { res, parsed } = await sendReq(cfg.model);
  if (!res.ok && (res.status === 400 || res.status === 403 || res.status === 404)) {
    const prevModel = cfg.model;
    const synced = await syncModels().catch(() => ({ selectedModel: "" }));
    if (synced.selectedModel && synced.selectedModel !== prevModel) {
      ({ res, parsed } = await sendReq(synced.selectedModel));
    }
  }

  if (!res.ok || parsed.error) {
    throw new Error(parsed.error || `9Router HTTP ${res.status}`);
  }
  if (!parsed.text) {
    throw new Error("Empty assistant message from 9Router.");
  }
  return parsed.text;
}

async function injectScriptsToExistingTabs() {
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (!tab.id || !tab.url || !/rikkei\.edu\.vn/i.test(tab.url)) continue;
      await chrome.scripting
        .executeScript({ target: { tabId: tab.id }, files: ["src/content/page-bridge.js"], world: "MAIN" })
        .catch(() => {});
      await chrome.scripting
        .executeScript({
          target: { tabId: tab.id },
          files: [
            "src/content/lms-shared.js",
            "src/content/lms-inspector.js",
            "src/content/lms-video.js",
            "src/content/lms-reading.js",
            "src/content/lms-quiz.js",
            "src/content/lms-scanner.js",
            "src/content/lms-assignment.js",
            "src/content/auto-runner.js",
            "src/shared/answer-import.js",
            "src/content/pinned-panel.js",
          ],
        })
        .catch(() => {});
    }
  } catch {}
}

const LOG_KEY_PREFIX = "lms_bd_log_";
const LOG_INDEX_KEY = "lms_bd_log_index";
const MAX_STORED_LOGS = 100;
const logQueues = new Map();

const ANSWER_BANK_KEY = "lms_bd_answer_bank_v1";
let answerQueue = Promise.resolve();
let bundledAnswersCache = null;

function sanitizeFilePart(str, maxLen = 56) {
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

function buildLogFilename(logObj) {
  const meta = logObj?.meta || {};
  const sessionPart = sanitizeFilePart(meta.sessionLabel || "", 24);
  const lessonPart = sanitizeFilePart(meta.lessonName || meta.lessonId || "lesson", 64);
  const shortId = sanitizeFilePart(String(meta.lessonId || "").slice(-6), 8);
  const name = [sessionPart, lessonPart, shortId].filter(Boolean).join("__") || "lesson_log";
  return `bin/${name}.json`;
}

function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function trimForLog(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    return value.length > 4000 ? `${value.slice(0, 4000)}...[truncated]` : value;
  }
  if (typeof value !== "object") return value;
  if (depth >= 7) return "[max-depth]";
  if (Array.isArray(value)) {
    return value.map((item) => trimForLog(item, depth + 1));
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (/^(authorization|cookie|apikey|token)$/i.test(k)) continue;
    out[k] = trimForLog(v, depth + 1);
  }
  return out;
}

function computeLogSummary(logObj) {
  const startedMs = logObj.startedAt ? new Date(logObj.startedAt).getTime() : 0;
  const updatedMs = logObj.updatedAt ? new Date(logObj.updatedAt).getTime() : Date.now();
  const totalDurationSec = startedMs && updatedMs >= startedMs ? Math.round((updatedMs - startedMs) / 1000) : 0;

  const events = Array.isArray(logObj.events) ? logObj.events : [];
  const apiCalls = Array.isArray(logObj.apiCalls) ? logObj.apiCalls : [];
  const errors = Array.isArray(logObj.errors) ? logObj.errors : [];

  const stagesVisited = [...new Set(events.map((e) => e?.stage).filter(Boolean))];
  const snap = logObj.lessonSnapshot || {};

  const openCalls = apiCalls
    .filter((c) => typeof c?.path === "string" && /\/open(\?|$)/.test(c.path))
    .map((c) => ({
      ts: c.ts,
      source: c.source || "",
      status: c.status,
      createdAt: c.respJson?.data?.createdAt ?? c.respJson?.data?.progress?.createdAt ?? null,
    }));

  const videoPosts = apiCalls
    .filter((c) => c?.method === "POST" && typeof c?.path === "string" && /\/video(\?|$)/.test(c.path))
    .map((c) => {
      const vid = c.respJson?.data?.progress?.components?.video ?? c.respJson?.data?.components?.video ?? {};
      const reqAnswers = Array.isArray(c.reqBody?.answers) ? c.reqBody.answers : [];
      return {
        ts: c.ts,
        source: c.source || "",
        durationMs: c.durationMs ?? null,
        status: c.status,
        reqAnswersCount: reqAnswers.length,
        reqWatchPercent: c.reqBody?.watchPercent ?? null,
        respDone: vid.done ?? null,
        respWatchPercent: vid.watchPercent ?? null,
        respCorrectCount: Array.isArray(vid.correctQuestionIds) ? vid.correctQuestionIds.length : null,
        respUpdatedAt: vid.updatedAt ?? c.respJson?.data?.progress?.updatedAt ?? null,
        respMessage: c.respJson?.message ?? null,
        retryAfterMs: c.respJson?.retryAfterMs ?? c.respJson?.data?.retryAfterMs ?? null,
      };
    });

  const qCount = Number(snap.videoQuestionCount ?? 0);
  const firstAllCorrect =
    videoPosts.find((p) => (qCount > 0 ? p.respCorrectCount !== null && p.respCorrectCount >= qCount : true)) || null;
  const firstDoneTrue = videoPosts.find((p) => p.respDone === true) || null;
  const waitSecFromAllCorrectToDone =
    firstAllCorrect && firstDoneTrue ? Math.round((firstDoneTrue.ts - firstAllCorrect.ts) / 1000) : null;

  return {
    totalDurationSec,
    stagesVisited,
    apiCallCount: apiCalls.length,
    eventCount: events.length,
    errorCount: errors.length,
    videoDebug: {
      expectedVideoWatchTime: snap.expectedVideoWatchTime ?? null,
      videoDuration: snap.videoDuration ?? null,
      completionSettings: snap.completionSettings ?? null,
      initialProgressCreatedAt: snap.initialProgress?.createdAt ?? snap.initialProgress?.openedAt ?? null,
      openCalls,
      videoPosts,
      firstAllCorrectTs: firstAllCorrect ? firstAllCorrect.ts : null,
      firstDoneTrueTs: firstDoneTrue ? firstDoneTrue.ts : null,
      waitSecFromAllCorrectToDone,
    },
  };
}

function enqueueLessonLogOp(lessonId, fn) {
  const key = String(lessonId || "unknown");
  const prev = logQueues.get(key) || Promise.resolve();
  const next = prev.then(fn, fn);
  logQueues.set(
    key,
    next.finally(() => {
      if (logQueues.get(key) === next) logQueues.delete(key);
    }),
  );
  return next;
}

async function readLessonLog(lessonId) {
  const storageKey = `${LOG_KEY_PREFIX}${lessonId}`;
  const res = await chrome.storage.local.get([storageKey]);
  if (res && res[storageKey]) return res[storageKey];
  const nowIso = new Date().toISOString();
  return {
    meta: { lessonId },
    startedAt: nowIso,
    updatedAt: nowIso,
    lessonSnapshot: {},
    events: [],
    apiCalls: [],
    errors: [],
    summary: {},
  };
}

async function writeLessonLog(lessonId, logObj) {
  const storageKey = `${LOG_KEY_PREFIX}${lessonId}`;
  const idxRes = await chrome.storage.local.get([LOG_INDEX_KEY]);
  let index = Array.isArray(idxRes?.[LOG_INDEX_KEY]) ? idxRes[LOG_INDEX_KEY] : [];
  index = [lessonId, ...index.filter((id) => id !== lessonId)];
  const toRemove = [];
  if (index.length > MAX_STORED_LOGS) {
    const dropped = index.splice(MAX_STORED_LOGS);
    for (const id of dropped) toRemove.push(`${LOG_KEY_PREFIX}${id}`);
  }
  await chrome.storage.local.set({ [storageKey]: logObj, [LOG_INDEX_KEY]: index });
  if (toRemove.length > 0) {
    await chrome.storage.local.remove(toRemove).catch(() => {});
  }
}

async function handleLogInit(msg) {
  const lessonId = msg.meta?.lessonId || msg.lessonId;
  if (!lessonId) return { ok: false, error: "Missing lessonId" };
  return enqueueLessonLogOp(lessonId, async () => {
    const logObj = await readLessonLog(lessonId);
    const cfg = await getConfig();
    const { apiKey: _drop, models: _dropModels, ...safeCfg } = cfg;
    const extVer = chrome.runtime.getManifest?.().version || "";
    logObj.meta = {
      ...logObj.meta,
      ...trimForLog(msg.meta || {}),
      lessonId,
      extensionVersion: extVer,
      configSnapshot: safeCfg,
    };
    if (msg.lessonSnapshot && Object.keys(msg.lessonSnapshot).length > 0) {
      logObj.lessonSnapshot = {
        ...logObj.lessonSnapshot,
        ...trimForLog(msg.lessonSnapshot),
      };
    }
    logObj.updatedAt = new Date().toISOString();
    logObj.summary = computeLogSummary(logObj);
    await writeLessonLog(lessonId, logObj);
    return { ok: true, filename: buildLogFilename(logObj) };
  });
}

async function downloadTextFile(filename, textContent, mimeType = "text/plain") {
  const dataUrl = `data:${mimeType};charset=utf-8;base64,${utf8ToBase64(String(textContent || ""))}`;

  const tryDownload = (targetName) =>
    new Promise((resolve, reject) => {
      chrome.downloads.download(
        {
          url: dataUrl,
          filename: targetName,
          conflictAction: "overwrite",
          saveAs: false,
        },
        (downloadId) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }
          resolve({ downloadId, filename: targetName });
        },
      );
    });

  try {
    return await tryDownload(filename);
  } catch (err) {
    if (filename.includes("/")) {
      const flatName = filename.replace(/\//g, "__");
      return await tryDownload(flatName);
    }
    throw err;
  }
}

async function downloadJsonFile(filename, jsonObj) {
  return downloadTextFile(filename, JSON.stringify(jsonObj, null, 2), "application/json");
}

async function handleExportMarkdown(msg) {
  const content = String(msg?.content || "");
  if (!content.trim()) {
    return { ok: false, error: "Nội dung Markdown trống." };
  }
  let filename = String(msg?.filename || "btvn/bai_tap.md").trim();
  if (!/\.md$/i.test(filename)) filename += ".md";
  const dl = await downloadTextFile(filename, content, "text/markdown");
  return { ok: true, filename: dl.filename };
}

async function handleLogAppend(msg) {
  const lessonId = msg.lessonId;
  if (!lessonId || !msg.entry) return { ok: false, error: "Missing lessonId or entry" };
  return enqueueLessonLogOp(lessonId, async () => {
    const cfg = await getConfig();
    if (cfg.debugLogEnabled === false) return { ok: true, skipped: true };
    const logObj = await readLessonLog(lessonId);
    const cleaned = trimForLog(msg.entry);
    if (msg.kind === "api") {
      logObj.apiCalls.push(cleaned);
      if (logObj.apiCalls.length > 250) logObj.apiCalls = logObj.apiCalls.slice(-250);
    } else if (msg.kind === "error") {
      logObj.errors.push(cleaned);
      if (logObj.errors.length > 50) logObj.errors = logObj.errors.slice(-50);
    } else {
      logObj.events.push(cleaned);
      if (logObj.events.length > 400) logObj.events = logObj.events.slice(-400);
    }
    logObj.updatedAt = new Date().toISOString();
    await writeLessonLog(lessonId, logObj);
    return { ok: true };
  });
}

async function handleLogFlush(msg) {
  const lessonId = msg.lessonId;
  if (!lessonId) return { ok: false, error: "Missing lessonId" };
  return enqueueLessonLogOp(lessonId, async () => {
    const logObj = await readLessonLog(lessonId);
    if (msg.reason) {
      logObj.events.push({ ts: Date.now(), type: "flush", reason: msg.reason });
      if (logObj.events.length > 400) logObj.events = logObj.events.slice(-400);
    }
    logObj.updatedAt = new Date().toISOString();
    logObj.summary = computeLogSummary(logObj);
    await writeLessonLog(lessonId, logObj);

    const filename = buildLogFilename(logObj);
    if (msg.downloadNow === true) {
      const dl = await downloadJsonFile(filename, logObj);
      return {
        ok: true,
        filename: dl.filename,
        apiCallCount: logObj.apiCalls.length,
        eventCount: logObj.events.length,
      };
    }

    return {
      ok: true,
      storedInBin: true,
      filename,
      apiCallCount: logObj.apiCalls.length,
      eventCount: logObj.events.length,
    };
  });
}

async function handleLogList() {
  const idxRes = await chrome.storage.local.get([LOG_INDEX_KEY]);
  const index = Array.isArray(idxRes?.[LOG_INDEX_KEY]) ? idxRes[LOG_INDEX_KEY] : [];
  if (index.length === 0) return { ok: true, items: [] };

  const keys = index.map((id) => `${LOG_KEY_PREFIX}${id}`);
  const stored = await chrome.storage.local.get(keys);
  const items = [];
  for (const id of index) {
    const logObj = stored?.[`${LOG_KEY_PREFIX}${id}`];
    if (!logObj) continue;
    items.push({
      lessonId: id,
      sessionLabel: logObj.meta?.sessionLabel || "",
      lessonName: logObj.meta?.lessonName || id,
      filename: buildLogFilename(logObj),
      apiCallCount: Array.isArray(logObj.apiCalls) ? logObj.apiCalls.length : 0,
      eventCount: Array.isArray(logObj.events) ? logObj.events.length : 0,
      errorCount: Array.isArray(logObj.errors) ? logObj.errors.length : 0,
      updatedAt: logObj.updatedAt || "",
    });
  }
  return { ok: true, items };
}

async function handleLogExportAll() {
  const idxRes = await chrome.storage.local.get([LOG_INDEX_KEY]);
  const index = Array.isArray(idxRes?.[LOG_INDEX_KEY]) ? idxRes[LOG_INDEX_KEY] : [];
  if (index.length === 0) {
    return { ok: true, exported: [], failed: [], total: 0 };
  }

  const keys = index.map((id) => `${LOG_KEY_PREFIX}${id}`);
  const stored = await chrome.storage.local.get(keys);
  const exported = [];
  const failed = [];

  for (let i = 0; i < index.length; i++) {
    const id = index[i];
    const logObj = stored?.[`${LOG_KEY_PREFIX}${id}`];
    if (!logObj) continue;
    logObj.summary = computeLogSummary(logObj);
    const targetName = buildLogFilename(logObj);
    try {
      const dl = await downloadJsonFile(targetName, logObj);
      exported.push({ lessonId: id, filename: dl.filename });
    } catch (e) {
      failed.push({ lessonId: id, filename: targetName, error: e.message });
    }
    if (i < index.length - 1) {
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  return { ok: true, exported, failed, total: exported.length + failed.length };
}

async function handleLogDelete(lessonIds) {
  const toDelete = new Set(Array.isArray(lessonIds) ? lessonIds.filter(Boolean) : []);
  if (toDelete.size === 0) return { ok: true, deletedCount: 0, remainingCount: 0 };

  const idxRes = await chrome.storage.local.get([LOG_INDEX_KEY]);
  const index = Array.isArray(idxRes?.[LOG_INDEX_KEY]) ? idxRes[LOG_INDEX_KEY] : [];
  const remaining = index.filter((id) => !toDelete.has(id));
  const removeKeys = [...toDelete].map((id) => `${LOG_KEY_PREFIX}${id}`);

  await chrome.storage.local.set({ [LOG_INDEX_KEY]: remaining });
  await chrome.storage.local.remove(removeKeys).catch(() => {});
  return { ok: true, deletedCount: index.length - remaining.length, remainingCount: remaining.length };
}

function normKey(s) {
  return String(s || "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

async function loadBundledAnswers() {
  if (bundledAnswersCache) return bundledAnswersCache;
  try {
    const url = chrome.runtime.getURL("src/data/answers.json");
    const res = await fetch(url);
    if (res.ok) {
      const json = await res.json();
      if (json && typeof json === "object" && json.lessons) {
        bundledAnswersCache = json;
        return bundledAnswersCache;
      }
    }
  } catch {}
  bundledAnswersCache = { version: 1, updatedAt: null, lessons: {} };
  return bundledAnswersCache;
}

function cloneAnswerBank(bank) {
  return {
    version: bank?.version || 1,
    updatedAt: bank?.updatedAt || null,
    lessons: bank?.lessons ? JSON.parse(JSON.stringify(bank.lessons)) : {},
  };
}

async function getMergedAnswerBank() {
  const [bundled, storedRes] = await Promise.all([
    loadBundledAnswers(),
    chrome.storage.local.get([ANSWER_BANK_KEY]),
  ]);
  const merged = cloneAnswerBank(bundled);
  const runtime = storedRes?.[ANSWER_BANK_KEY];
  return mergeAnswerBanks(merged, runtime);
}

function mergeAnswerBanks(merged, runtime, preferNewer = false) {
  if (!runtime?.lessons) return merged;
  merged.updatedAt = runtime.updatedAt || merged.updatedAt;
  for (const [lessonId, lData] of Object.entries(runtime.lessons)) {
    if (!lData || typeof lData !== "object") continue;
    const targetLesson = (merged.lessons[lessonId] = merged.lessons[lessonId] || {
      lessonId,
      courseId: lData.courseId || "",
      sessionLabel: lData.sessionLabel || "",
      lessonName: lData.lessonName || "",
      updatedAt: lData.updatedAt || null,
      stages: {},
    });
    if (lData.courseId) targetLesson.courseId = lData.courseId;
    if (lData.sessionLabel) targetLesson.sessionLabel = lData.sessionLabel;
    if (lData.lessonName) targetLesson.lessonName = lData.lessonName;
    if (lData.updatedAt) targetLesson.updatedAt = lData.updatedAt;

    const stages = lData.stages || {};
    for (const [stageName, stData] of Object.entries(stages)) {
      if (!stData || typeof stData !== "object") continue;
      const targetStage = (targetLesson.stages[stageName] = targetLesson.stages[stageName] || { questions: {} });
      if (!targetStage.questions) targetStage.questions = {};
      if (stData.quizId) targetStage.quizId = stData.quizId;
      for (const [qId, qEntry] of Object.entries(stData.questions || {})) {
        const current = targetStage.questions[qId];
        if (qEntry && (!preferNewer || !current || (qEntry.updatedAt || "") > (current.updatedAt || ""))) {
          targetStage.questions[qId] = qEntry;
        }
      }
    }
  }
  return merged;
}

function enqueueAnswerOp(fn) {
  const next = answerQueue.then(fn, fn);
  answerQueue = next.catch(() => {});
  return next;
}

async function handleAnswersSave(msg) {
  const meta = msg.meta || {};
  const lessonId = meta.lessonId || msg.lessonId;
  const stage = msg.stage;
  const items = Array.isArray(msg.items) ? msg.items : [];
  if (!lessonId || !stage || items.length === 0) {
    return { ok: true, savedCount: 0, totalLessons: 0 };
  }

  return enqueueAnswerOp(async () => {
    const storedRes = await chrome.storage.local.get([ANSWER_BANK_KEY]);
    const bank = cloneAnswerBank(storedRes?.[ANSWER_BANK_KEY]);
    const nowIso = new Date().toISOString();

    const lessonEntry = (bank.lessons[lessonId] = bank.lessons[lessonId] || {
      lessonId,
      courseId: meta.courseId || "",
      sessionLabel: meta.sessionLabel || "",
      lessonName: meta.lessonName || "",
      updatedAt: nowIso,
      stages: {},
    });
    if (meta.courseId) lessonEntry.courseId = meta.courseId;
    if (meta.sessionLabel) lessonEntry.sessionLabel = meta.sessionLabel;
    if (meta.lessonName) lessonEntry.lessonName = meta.lessonName;
    lessonEntry.updatedAt = nowIso;

    const stageEntry = (lessonEntry.stages[stage] = lessonEntry.stages[stage] || { questions: {} });
    if (!stageEntry.questions) stageEntry.questions = {};
    if (msg.quizId) stageEntry.quizId = msg.quizId;

    let savedCount = 0;
    for (const it of items) {
      if (!it || !it.questionId) continue;
      stageEntry.questions[it.questionId] = {
        questionId: it.questionId,
        questionText: String(it.questionText || ""),
        type: it.type || "",
        correctOptionIds: Array.isArray(it.correctOptionIds) ? it.correctOptionIds : [],
        correctOptionTexts: Array.isArray(it.correctOptionTexts) ? it.correctOptionTexts : [],
        answer: typeof it.answer === "string" ? it.answer : "",
        score: it.score ?? null,
        passed: Boolean(it.passed),
        updatedAt: nowIso,
      };
      savedCount++;
    }

    bank.updatedAt = nowIso;
    await chrome.storage.local.set({ [ANSWER_BANK_KEY]: bank });
    return { ok: true, savedCount, totalLessons: Object.keys(bank.lessons).length };
  });
}

function resolveOptionIdsForQuestion(entry, qOptions) {
  const opts = Array.isArray(qOptions) ? qOptions : [];
  if (opts.length === 0) return [];
  const validIds = new Set(opts.map((o) => o.id).filter(Boolean));
  const idMatches = (entry.correctOptionIds || []).filter((id) => validIds.has(id));
  if (idMatches.length > 0) return idMatches;

  const targetTexts = new Set((entry.correctOptionTexts || []).map(normKey).filter(Boolean));
  if (targetTexts.size === 0) return [];
  return opts.filter((o) => targetTexts.has(normKey(o.text))).map((o) => o.id).filter(Boolean);
}

async function handleAnswersLookup(msg) {
  const lessonId = msg.lessonId || "";
  const lessonNameNorm = normKey(msg.lessonName || "");
  const stage = msg.stage || "";
  const questions = Array.isArray(msg.questions) ? msg.questions : [];

  const bank = await getMergedAnswerBank();
  const totalLessons = Object.keys(bank.lessons || {}).length;
  const matches = {};
  if (!stage || questions.length === 0) {
    return { ok: true, matches, matchedCount: 0, totalLessons };
  }

  const allLessons = Object.values(bank.lessons || {});
  const sameLessonObj = lessonId ? bank.lessons[lessonId] : null;
  const sameNameLessons = lessonNameNorm
    ? allLessons.filter((l) => l && l.lessonId !== lessonId && normKey(l.lessonName) === lessonNameNorm)
    : [];

  let matchedCount = 0;
  for (const q of questions) {
    const qid = q.id || q.questionId;
    if (!qid) continue;
    const qNorm = normKey(q.content || q.questionText || "");

    let entry = sameLessonObj?.stages?.[stage]?.questions?.[qid] || null;
    let source = entry ? "exact_id" : "";

    if (!entry && qNorm) {
      for (const l of sameNameLessons) {
        const qs = Object.values(l?.stages?.[stage]?.questions || {});
        const hit = qs.find((e) => normKey(e.questionText) === qNorm);
        if (hit) {
          entry = hit;
          source = "same_lesson_text";
          break;
        }
      }
    }

    if (!entry && qNorm) {
      for (const l of allLessons) {
        const qs = Object.values(l?.stages?.[stage]?.questions || {});
        const hit = qs.find((e) => normKey(e.questionText) === qNorm);
        if (hit) {
          entry = hit;
          source = "global_text";
          break;
        }
      }
    }

    if (!entry) continue;

    if (stage === "read") {
      const ans = String(entry.answer || "").trim();
      if (ans && (entry.passed === true || Number(entry.score) >= 70)) {
        matches[qid] = { answer: ans, score: entry.score ?? 100, passed: true, source };
        matchedCount++;
      }
    } else {
      const optionIds = resolveOptionIdsForQuestion(entry, q.options);
      if (optionIds.length > 0) {
        matches[qid] = {
          optionIds,
          questionText: entry.questionText || "",
          source,
        };
        matchedCount++;
      }
    }
  }

  return { ok: true, matches, matchedCount, totalLessons };
}

function countBankQuestions(bank) {
  let qCount = 0;
  for (const l of Object.values(bank?.lessons || {})) {
    for (const st of Object.values(l?.stages || {})) {
      qCount += Object.keys(st?.questions || {}).length;
    }
  }
  return qCount;
}

async function handleAnswersStats() {
  const [bank, idxRes] = await Promise.all([
    getMergedAnswerBank(),
    chrome.storage.local.get([LOG_INDEX_KEY]),
  ]);
  const binCount = Array.isArray(idxRes?.[LOG_INDEX_KEY]) ? idxRes[LOG_INDEX_KEY].length : 0;
  return {
    ok: true,
    answerLessons: Object.keys(bank.lessons || {}).length,
    answerQuestions: countBankQuestions(bank),
    binCount,
  };
}

function validateImportedAnswers(bank) {
  const isRecord = (value) => value && typeof value === "object" && !Array.isArray(value);
  const isId = (value) => typeof value === "string" && /^[\w-]+$/.test(value) && !Object.hasOwn(Object.prototype, value) && value !== "prototype";
  const strings = (value) => Array.isArray(value) && value.every((item) => typeof item === "string");
  const optionalStrings = (object, keys) => keys.every((key) => object[key] == null || typeof object[key] === "string");
  const fail = () => { throw new Error("File answers.json không đúng định dạng kho đáp án phiên bản 1."); };
  if (!isRecord(bank) || bank.version !== 1 || !isRecord(bank.lessons)) fail();
  for (const [lessonId, lesson] of Object.entries(bank.lessons)) {
    if (!isId(lessonId) || !isRecord(lesson) || lesson.lessonId !== lessonId || !isRecord(lesson.stages) ||
      !optionalStrings(lesson, ["courseId", "sessionLabel", "lessonName", "updatedAt"])) fail();
    for (const [stage, data] of Object.entries(lesson.stages)) {
      if (!["video", "read", "quiz"].includes(stage) || !isRecord(data) || !isRecord(data.questions) ||
        !optionalStrings(data, ["quizId"])) fail();
      for (const [questionId, entry] of Object.entries(data.questions)) {
        if (!isId(questionId) || !isRecord(entry) || entry.questionId !== questionId ||
          !strings(entry.correctOptionIds) || !strings(entry.correctOptionTexts) ||
          typeof entry.answer !== "string" || typeof entry.questionText !== "string" ||
          typeof entry.passed !== "boolean" || (entry.score != null && !Number.isFinite(entry.score)) ||
          !optionalStrings(entry, ["type", "updatedAt"])) fail();
      }
    }
  }
  if (countBankQuestions(bank) === 0) throw new Error("File không có đáp án để nhập.");
}

async function handleAnswersImport(bank) {
  validateImportedAnswers(bank);
  await enqueueAnswerOp(async () => {
    const merged = mergeAnswerBanks(await getMergedAnswerBank(), bank, true);
    merged.updatedAt = new Date().toISOString();
    await chrome.storage.local.set({ [ANSWER_BANK_KEY]: merged });
  });
  return handleAnswersStats();
}

const ANSWER_DOWNLOAD_PATH = "bin/answers.json";
const DOWNLOAD_DOCUMENT = "src/background/download.html";
let openingDownloadDocument;
let answerExportQueue = Promise.resolve();

async function ensureDownloadDocument() {
  if (!openingDownloadDocument) {
    openingDownloadDocument = (async () => {
      const url = chrome.runtime.getURL(DOWNLOAD_DOCUMENT);
      const exists = chrome.runtime.getContexts
        ? (await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"], documentUrls: [url] })).length > 0
        : (await self.clients.matchAll()).some((client) => client.url === url);
      if (!exists) {
        await chrome.offscreen.createDocument({
          url: DOWNLOAD_DOCUMENT,
          reasons: ["BLOBS"],
          justification: "Create a downloadable JSON file from the local answer bank.",
        });
      }
    })().finally(() => { openingDownloadDocument = undefined; });
  }
  await openingDownloadDocument;
}

async function exportAnswersFile() {
  const bank = await getMergedAnswerBank();
  await ensureDownloadDocument();
  const response = await chrome.runtime.sendMessage({ target: "answer-download", text: JSON.stringify(bank, null, 2) });
  const url = response?.url;
  if (!url) throw new Error("Không tạo được file answers.json.");
  try {
    await chrome.downloads.download({ url, filename: ANSWER_DOWNLOAD_PATH, conflictAction: "overwrite", saveAs: false });
  } catch (error) {
    chrome.runtime.sendMessage({ target: "answer-download", revoke: url }).catch(() => {});
    throw error;
  }
  return {
    ok: true,
    filename: ANSWER_DOWNLOAD_PATH,
    totalLessons: Object.keys(bank.lessons || {}).length,
    totalQuestions: countBankQuestions(bank),
  };
}

function handleAnswersExport() {
  const next = answerExportQueue.then(exportAnswersFile);
  answerExportQueue = next.catch(() => {});
  return next;
}

chrome.downloads.onChanged.addListener(async ({ id, state }) => {
  if (state?.current !== "complete" && state?.current !== "interrupted") return;
  const [download] = await chrome.downloads.search({ id }).catch(() => []);
  if (download?.url?.startsWith(`blob:${chrome.runtime.getURL("")}`)) {
    chrome.runtime.sendMessage({ target: "answer-download", revoke: download.url }).catch(() => {});
  }
});

chrome.runtime.onInstalled.addListener(() => {
  injectScriptsToExistingTabs();
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || !msg.type) return false;

  if (msg.type === "LMS_BD_GET_CONFIG") {
    getConfig()
      .then((cfg) => sendResponse({ ok: true, config: cfg }))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }

  if (msg.type === "LMS_BD_SAVE_CONFIG") {
    saveConfig(msg.patch || {})
      .then((cfg) => sendResponse({ ok: true, config: cfg }))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }

  if (msg.type === "LMS_BD_SYNC_MODELS") {
    syncModels(msg.overrideCfg || null)
      .then((res) => sendResponse({ ok: true, ...res }))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }

  if (msg.type === "LMS_BD_CHAT") {
    callChatCompletion(msg.messages || [], msg.temperature ?? 0.2)
      .then((text) => sendResponse({ ok: true, text }))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }

  if (msg.type === "LMS_BD_SET_STATUS") {
    chrome.storage.local.set({ runtimeStatus: msg.status || null }).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === "LMS_BD_ENSURE_TAB_SCRIPT" && msg.tabId) {
    chrome.tabs
      .get(msg.tabId)
      .then((tab) => {
        if (!tab?.url || !/rikkei\.edu\.vn/i.test(tab.url)) {
          return sendResponse({ ok: false, error: "Chỉ hỗ trợ trang rikkei.edu.vn." });
        }
        return chrome.scripting
          .executeScript({ target: { tabId: msg.tabId }, files: ["src/shared/answer-import.js", "src/content/pinned-panel.js"] })
          .then(() => sendResponse({ ok: true }));
      })
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }

  if (msg.type === "LMS_BD_LOG_INIT") {
    handleLogInit(msg)
      .then((res) => sendResponse(res))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }

  if (msg.type === "LMS_BD_LOG_APPEND") {
    handleLogAppend(msg)
      .then((res) => sendResponse(res))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }

  if (msg.type === "LMS_BD_LOG_FLUSH") {
    handleLogFlush(msg)
      .then((res) => sendResponse(res))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }

  if (msg.type === "LMS_BD_LOG_LIST") {
    handleLogList()
      .then((res) => sendResponse(res))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }

  if (msg.type === "LMS_BD_LOG_EXPORT_ALL") {
    handleLogExportAll()
      .then((res) => sendResponse(res))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }

  if (msg.type === "LMS_BD_LOG_DELETE") {
    handleLogDelete(msg.lessonIds)
      .then((res) => sendResponse(res))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }

  if (msg.type === "LMS_BD_ANSWERS_SAVE") {
    handleAnswersSave(msg)
      .then((res) => sendResponse(res))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }

  if (msg.type === "LMS_BD_ANSWERS_LOOKUP") {
    handleAnswersLookup(msg)
      .then((res) => sendResponse(res))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }

  if (msg.type === "LMS_BD_ANSWERS_STATS") {
    handleAnswersStats()
      .then((res) => sendResponse(res))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }

  if (msg.type === "LMS_BD_ANSWERS_EXPORT") {
    handleAnswersExport()
      .then((res) => sendResponse(res))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }

  if (msg.type === "LMS_BD_ANSWERS_IMPORT") {
    handleAnswersImport(msg.bank)
      .then((res) => sendResponse(res))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }

  if (msg.type === "LMS_BD_EXPORT_MARKDOWN") {
    handleExportMarkdown(msg)
      .then((res) => sendResponse(res))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }

  if (msg.type === "LMS_BD_OPEN_DOCS") {
    const docsUrl = chrome.runtime.getURL("src/docs/docs.html");
    chrome.tabs
      .create({ url: docsUrl })
      .then(() => sendResponse({ ok: true, url: docsUrl }))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }

  return false;
});
