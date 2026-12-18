document.addEventListener("DOMContentLoaded", async () => {
  document.getElementById("extension-version").textContent = `v${chrome.runtime.getManifest().version}`;
  "use strict";

  const toggleAutoEnabled = document.getElementById("toggle-auto-enabled");
  const toggleAutoCors = document.getElementById("toggle-auto-cors");
  const togglePinnedUi = document.getElementById("toggle-pinned-ui");
  const toggleUnlockSeek = document.getElementById("toggle-unlock-seek");
  const toggleDebugLog = document.getElementById("toggle-debug-log");
  const binStatsLine = document.getElementById("bin-stats-line");
  const btnScanAnswers = document.getElementById("btn-scan-answers");
  const btnScanAssignment = document.getElementById("btn-scan-assignment");
  const btnExportLog = document.getElementById("btn-export-log");
  const btnClearBin = document.getElementById("btn-clear-bin");
  const btnExportAnswers = document.getElementById("btn-export-answers");
  const binModal = document.getElementById("bin-modal");
  const binModalList = document.getElementById("bin-modal-list");
  const chkBinAll = document.getElementById("chk-bin-all");
  const btnBinDelete = document.getElementById("btn-bin-delete");
  const btnBinCancel = document.getElementById("btn-bin-cancel");
  const btnBinCloseX = document.getElementById("btn-bin-close-x");
  const btnPinUi = document.getElementById("btn-pin-ui");
  const btnOpenDocs = document.getElementById("btn-open-docs");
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

  async function refreshBinStats() {
    const resp = await sendBg({ type: "LMS_BD_ANSWERS_STATS" }).catch(() => null);
    if (resp?.ok && binStatsLine) {
      binStatsLine.textContent = `Bin: ${resp.binCount} bài · Kho đáp án: ${resp.answerLessons} bài (${resp.answerQuestions} câu)`;
    }
  }

  function closeBinModal() {
    binModal.hidden = true;
  }

  async function openBinModal() {
    const resp = await sendBg({ type: "LMS_BD_LOG_LIST" }).catch((e) => ({ ok: false, error: e.message }));
    if (!resp?.ok) {
      setBanner(`Lỗi đọc Bin: ${resp?.error || "Không rõ"}`, "err");
      return;
    }
    const items = resp.items || [];
    while (binModalList.firstChild) binModalList.removeChild(binModalList.firstChild);
    chkBinAll.checked = false;

    if (items.length === 0) {
      const empty = document.createElement("div");
      empty.className = "modal-empty";
      empty.textContent = "Bin đang trống (chưa có log bài học nào).";
      binModalList.appendChild(empty);
      btnBinDelete.disabled = true;
    } else {
      btnBinDelete.disabled = false;
      items.forEach((it) => {
        const label = document.createElement("label");
        label.className = "bin-item";
        const chk = document.createElement("input");
        chk.type = "checkbox";
        chk.value = it.lessonId;
        chk.className = "bin-item-chk";
        const meta = document.createElement("div");
        meta.className = "bin-item-meta";
        const title = document.createElement("div");
        title.className = "bin-item-title";
        title.textContent = [it.sessionLabel, it.lessonName].filter(Boolean).join(" — ") || it.lessonId;
        const sub = document.createElement("div");
        sub.className = "bin-item-sub";
        sub.textContent = `${it.apiCallCount} API · ${it.eventCount} event${it.errorCount ? ` · ${it.errorCount} lỗi` : ""}`;
        meta.append(title, sub);
        label.append(chk, meta);
        binModalList.appendChild(label);
      });
    }
    binModal.hidden = false;
  }

  const initResp = await sendBg({ type: "LMS_BD_GET_CONFIG" }).catch(() => null);
  if (initResp?.ok && initResp.config) {
    const cfg = initResp.config;
    toggleAutoEnabled.checked = cfg.autoEnabled !== false;
    toggleAutoCors.checked = cfg.autoCors !== false;
    toggleUnlockSeek.checked = cfg.unlockVideoSeek !== false;
    toggleDebugLog.checked = cfg.debugLogEnabled !== false;
    syncPinStateUI(cfg.pinnedUI);
    inputBaseUrl.value = cfg.baseUrl || "http://localhost:20128/v1";
    inputApiKey.value = cfg.apiKey || "";
    renderModels(cfg.models || [], cfg.model || "");
    if (!cfg.models || cfg.models.length === 0) {
      syncModels(true);
    }
  }
  refreshBinStats();

  const stored = await chrome.storage.local.get(["runtimeStatus"]).catch(() => ({}));
  if (stored?.runtimeStatus?.text) {
    setBanner(`Trang LMS: ${stored.runtimeStatus.text}`, "");
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.lms_bd_answer_bank_v1) refreshBinStats();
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

  toggleUnlockSeek.addEventListener("change", () => {
    savePatch({ unlockVideoSeek: toggleUnlockSeek.checked });
    setBanner(
      toggleUnlockSeek.checked ? "Đã bật mở khóa tua Video." : "Đã tắt mở khóa tua Video.",
      toggleUnlockSeek.checked ? "ok" : "warn",
    );
  });

  toggleDebugLog.addEventListener("change", () => {
    savePatch({ debugLogEnabled: toggleDebugLog.checked });
    setBanner(
      toggleDebugLog.checked ? "Đã bật lưu log vào Bin." : "Đã tắt lưu log vào Bin.",
      toggleDebugLog.checked ? "ok" : "warn",
    );
  });

  btnOpenDocs.addEventListener("click", () => {
    sendBg({ type: "LMS_BD_OPEN_DOCS" }).catch(() => {});
  });

  btnScanAnswers.addEventListener("click", async () => {
    btnScanAnswers.disabled = true;
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      const tab = tabs?.[0];
      if (!tab?.id || !/rikkei\.edu\.vn/i.test(tab.url || "")) {
        setBanner("Hãy mở một trang khóa học/bài học trên rikkei.edu.vn để quét.", "warn");
        return;
      }
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => window.postMessage({ source: "LMS_BD_START_SCAN", mode: "course" }, "*"),
      });
      setBanner("Đang quét đáp án các bài đã mở trong khóa học (xem tiến độ trên trang)...", "ok");
    } catch (e) {
      setBanner(`Lỗi quét đáp án: ${e.message}`, "err");
    } finally {
      btnScanAnswers.disabled = false;
      refreshBinStats();
    }
  });

  btnScanAssignment.addEventListener("click", async () => {
    btnScanAssignment.disabled = true;
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      const tab = tabs?.[0];
      if (!tab?.id || !/rikkei\.edu\.vn/i.test(tab.url || "")) {
        setBanner("Hãy mở trang Bài tập (BTVN) trên rikkei.edu.vn để quét đề.", "warn");
        return;
      }
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => window.postMessage({ source: "LMS_BD_SCAN_ASSIGNMENT" }, "*"),
      });
      setBanner("Đang quét nội dung đề bài tập và xuất file .md...", "ok");
    } catch (e) {
      setBanner(`Lỗi quét đề: ${e.message}`, "err");
    } finally {
      btnScanAssignment.disabled = false;
    }
  });

  btnExportLog.addEventListener("click", async () => {
    btnExportLog.disabled = true;
    setBanner("Đang tải hàng loạt log trong Bin...", "");
    try {
      const resp = await sendBg({ type: "LMS_BD_LOG_EXPORT_ALL" });
      if (!resp?.ok) throw new Error(resp?.error || "Xuất Bin thất bại");
      if (resp.total === 0) {
        setBanner("Bin đang trống, chưa có log để tải.", "warn");
        return;
      }
      const okCount = resp.exported?.length || 0;
      const failCount = resp.failed?.length || 0;
      setBanner(
        failCount > 0
          ? `Đã tải ${okCount} file từ Bin, lỗi ${failCount}: ${resp.failed[0].error}`
          : `Đã tải ${okCount} file log từ Bin vào Downloads/bin/.`,
        failCount > 0 ? "warn" : "ok",
      );
    } catch (e) {
      setBanner(`Lỗi tải Bin: ${e.message}`, "err");
    } finally {
      btnExportLog.disabled = false;
      refreshBinStats();
    }
  });

  btnClearBin.addEventListener("click", () => {
    openBinModal();
  });

  chkBinAll.addEventListener("change", () => {
    const chks = binModalList.querySelectorAll(".bin-item-chk");
    chks.forEach((c) => {
      c.checked = chkBinAll.checked;
    });
  });

  btnBinCancel.addEventListener("click", closeBinModal);
  btnBinCloseX.addEventListener("click", closeBinModal);

  btnBinDelete.addEventListener("click", async () => {
    const selectedIds = [...binModalList.querySelectorAll(".bin-item-chk:checked")].map((c) => c.value);
    if (selectedIds.length === 0) {
      setBanner("Chưa chọn buổi/bài nào để xóa.", "warn");
      return;
    }
    btnBinDelete.disabled = true;
    try {
      const resp = await sendBg({ type: "LMS_BD_LOG_DELETE", lessonIds: selectedIds });
      if (!resp?.ok) throw new Error(resp?.error || "Xóa Bin thất bại");
      closeBinModal();
      setBanner(`Đã xóa ${resp.deletedCount} bài khỏi Bin (còn ${resp.remainingCount} bài).`, "ok");
      refreshBinStats();
    } catch (e) {
      setBanner(`Lỗi xóa Bin: ${e.message}`, "err");
    } finally {
      btnBinDelete.disabled = false;
    }
  });

  btnExportAnswers.addEventListener("click", async () => {
    btnExportAnswers.disabled = true;
    try {
      const resp = await sendBg({ type: "LMS_BD_ANSWERS_EXPORT" });
      if (!resp?.ok) throw new Error(resp?.error || "Xuất answers thất bại");
      setBanner(
        `Bắt đầu tải ${resp.filename} (${resp.totalLessons} bài, ${resp.totalQuestions} câu).`,
        "ok",
      );
    } catch (e) {
      setBanner(`Lỗi tải Answers: ${e.message}`, "err");
    } finally {
      btnExportAnswers.disabled = false;
      refreshBinStats();
    }
  });

  globalThis.lmsBindAnswerImport(document.getElementById("btn-import-answers"), document.body, sendBg, (result) => {
    setBanner(`Đã nhập JSON. Kho có ${result.answerLessons} bài (${result.answerQuestions} câu).`, "ok");
    refreshBinStats();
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
