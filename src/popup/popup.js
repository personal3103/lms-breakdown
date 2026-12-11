document.addEventListener("DOMContentLoaded", async () => {
  "use strict";

  const toggleAutoEnabled = document.getElementById("toggle-auto-enabled");
  const toggleAutoCors = document.getElementById("toggle-auto-cors");
  const togglePinnedUi = document.getElementById("toggle-pinned-ui");
  const btnPinUi = document.getElementById("btn-pin-ui");
  const inputBaseUrl = document.getElementById("input-base-url");
  const inputApiKey = document.getElementById("input-api-key");
  const btnToggleKey = document.getElementById("btn-toggle-key");
  const selectModel = document.getElementById("select-model");
  const btnSync = document.getElementById("btn-sync");
  const statusBanner = document.getElementById("status-banner");

  function sendBg(msg) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(msg, (resp) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        resolve(resp);
      });
    });
  }

  function setBanner(text, level = "") {
    statusBanner.textContent = text;
    statusBanner.className = "status-banner" + (level ? ` is-${level}` : "");
  }

  function renderModels(models, selectedModel) {
    while (selectModel.firstChild) {
      selectModel.removeChild(selectModel.firstChild);
    }
    if (!models || models.length === 0) {
      const opt = document.createElement("option");
      opt.value = selectedModel || "";
      opt.textContent = selectedModel || "Chưa đồng bộ model";
      selectModel.appendChild(opt);
      return;
    }
    models.forEach((m) => {
      const opt = document.createElement("option");
      opt.value = m.id;
      opt.textContent = m.owned_by === "combo" ? `[combo] ${m.id}` : m.id;
      selectModel.appendChild(opt);
    });
    if (selectedModel && models.some((m) => m.id === selectedModel)) {
      selectModel.value = selectedModel;
    }
  }

  async function syncModels(quiet = false) {
    btnSync.disabled = true;
    if (!quiet) setBanner("Đang đồng bộ danh sách model từ 9Router...", "");
    try {
      const resp = await sendBg({
        type: "LMS_BD_SYNC_MODELS",
        overrideCfg: {
          baseUrl: inputBaseUrl.value.trim(),
          apiKey: inputApiKey.value.trim(),
        },
      });
      if (!resp?.ok) throw new Error(resp?.error || "Không kết nối được 9Router");
      renderModels(resp.models, resp.selectedModel);
      if (!quiet) {
        setBanner(`Đã đồng bộ ${resp.models.length} model (${resp.selectedModel || "-"}).`, "ok");
      }
    } catch (e) {
      if (!quiet) {
        setBanner(`Lỗi đồng bộ: ${e.message}`, "err");
      }
    } finally {
      btnSync.disabled = false;
    }
  }

  async function savePatch(patch) {
    await sendBg({ type: "LMS_BD_SAVE_CONFIG", patch }).catch(() => {});
  }

  function syncPinStateUI(pinned) {
    const active = Boolean(pinned);
    togglePinnedUi.checked = active;
    btnPinUi.setAttribute("aria-pressed", active ? "true" : "false");
  }

  async function setPinnedMode(pinned) {
    const active = Boolean(pinned);
    syncPinStateUI(active);
    await savePatch({ pinnedUI: active });
    if (active) {
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        const tabId = tabs?.[0]?.id;
        if (tabId) {
          sendBg({ type: "LMS_BD_ENSURE_TAB_SCRIPT", tabId }).catch(() => {});
        }
      });
    }
    setBanner(active ? "Đã ghim UI trên trang rikkei.edu.vn." : "Đã bỏ ghim UI nổi.", active ? "ok" : "");
  }

  const initResp = await sendBg({ type: "LMS_BD_GET_CONFIG" }).catch(() => null);
  if (initResp?.ok && initResp.config) {
    const cfg = initResp.config;
    toggleAutoEnabled.checked = cfg.autoEnabled !== false;
    toggleAutoCors.checked = cfg.autoCors !== false;
    syncPinStateUI(cfg.pinnedUI);
    inputBaseUrl.value = cfg.baseUrl || "http://localhost:20128/v1";
    inputApiKey.value = cfg.apiKey || "";
    renderModels(cfg.models || [], cfg.model || "");
    if (!cfg.models || cfg.models.length === 0) {
      syncModels(true);
    }
  }

  const stored = await chrome.storage.local.get(["runtimeStatus"]).catch(() => ({}));
  if (stored?.runtimeStatus?.text) {
    setBanner(`Trang LMS: ${stored.runtimeStatus.text}`, "");
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.runtimeStatus?.newValue?.text) {
      setBanner(`Trang LMS: ${changes.runtimeStatus.newValue.text}`, "");
    }
  });

  toggleAutoEnabled.addEventListener("change", () => {
    savePatch({ autoEnabled: toggleAutoEnabled.checked });
    setBanner(toggleAutoEnabled.checked ? "Đã bật tự động chạy LMS." : "Đã tạm dừng tự động chạy.", "ok");
  });

  toggleAutoCors.addEventListener("change", () => {
    savePatch({ autoCors: toggleAutoCors.checked });
    setBanner(toggleAutoCors.checked ? "Đã bật CORS tự động qua Extension." : "Đã tắt CORS bridge.", toggleAutoCors.checked ? "ok" : "warn");
  });

  togglePinnedUi.addEventListener("change", () => {
    setPinnedMode(togglePinnedUi.checked);
  });

  btnPinUi.addEventListener("click", () => {
    setPinnedMode(!togglePinnedUi.checked);
  });

  inputBaseUrl.addEventListener("input", () => {
    savePatch({ baseUrl: inputBaseUrl.value.trim() });
  });

  inputBaseUrl.addEventListener("change", () => {
    syncModels(false);
  });

  inputApiKey.addEventListener("input", () => {
    savePatch({ apiKey: inputApiKey.value.trim() });
  });

  inputApiKey.addEventListener("change", () => {
    syncModels(false);
  });

  selectModel.addEventListener("change", () => {
    savePatch({ model: selectModel.value });
    setBanner(`Đã chọn model: ${selectModel.value}`, "ok");
  });

  btnToggleKey.addEventListener("click", () => {
    inputApiKey.type = inputApiKey.type === "password" ? "text" : "password";
  });

  btnSync.addEventListener("click", () => syncModels(false));
});
