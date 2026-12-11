"use strict";

const DEFAULT_CONFIG = {
  baseUrl: "http://localhost:20128/v1",
  apiKey: "sk-78bf283787fcd71a-imb7zq-b316a97a",
  model: "",
  models: [],
  autoEnabled: true,
  autoCors: true,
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
  if (!cfg.apiKey || !cfg.apiKey.trim()) throw new Error("Missing 9Router API key.");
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
            "src/content/auto-runner.js",
            "src/content/pinned-panel.js",
          ],
        })
        .catch(() => {});
    }
  } catch {}
}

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
          .executeScript({ target: { tabId: msg.tabId }, files: ["src/content/pinned-panel.js"] })
          .then(() => sendResponse({ ok: true }));
      })
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }

  return false;
});
