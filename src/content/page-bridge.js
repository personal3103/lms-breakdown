(function () {
  "use strict";

  if (window.__lmsBdBridgeInstalled) return;
  window.__lmsBdBridgeInstalled = true;

  function emitBridgeEvent(type, detail = {}) {
    try {
      window.postMessage(
        {
          source: "LMS_BD_BRIDGE_EVENT",
          entry: { ts: Date.now(), type, ...detail },
        },
        "*",
      );
    } catch {}
  }

  const origFetch = window.fetch;
  window.fetch = async function (input, init) {
    const startedAt = Date.now();
    const res = await origFetch.apply(this, arguments);
    try {
      const url = typeof input === "string" ? input : input?.url || "";
      const method = (init?.method || input?.method || "GET").toUpperCase();
      if (method === "POST" && /\/v1\/student\/progress\/lessons\/[^/]+\/(quiz|reading|video)/.test(url)) {
        const clone = res.clone();
        clone
          .json()
          .then((json) => {
            window.postMessage(
              {
                source: "LMS_BD_PAGE_BRIDGE",
                url,
                status: res.status,
                payload: json,
              },
              "*",
            );
          })
          .catch(() => {});
      }
      if (/\/v1\/student\//.test(url)) {
        let path = url;
        try {
          const parsedUrl = new URL(url, typeof location !== "undefined" ? location.origin : "https://lms-student.rikkei.edu.vn");
          path = parsedUrl.pathname + parsedUrl.search;
        } catch {}
        let reqBody = null;
        if (typeof init?.body === "string") {
          try {
            reqBody = JSON.parse(init.body);
          } catch {
            reqBody = init.body.slice(0, 500);
          }
        }
        const clone2 = res.clone();
        const parseBody =
          typeof clone2.text === "function"
            ? clone2.text().then((txt) => {
                try {
                  return JSON.parse(txt);
                } catch {
                  return { text: String(txt || "").slice(0, 500) };
                }
              })
            : clone2.json();
        parseBody
          .then((respJson) => {
            if (method === "GET" && respJson && typeof respJson === "object") {
              try {
                extractLessonsFromData(respJson);
              } catch {}
            }
            window.postMessage(
              {
                source: "LMS_BD_API_LOG",
                entry: {
                  source: "web",
                  ts: startedAt,
                  durationMs: Date.now() - startedAt,
                  method,
                  path,
                  reqBody,
                  status: res.status,
                  ok: Boolean(res.ok),
                  respJson,
                },
              },
              "*",
            );
          })
          .catch(() => {});
      }
    } catch {}
    return res;
  };

  let unlockSeekEnabled = true;
  try {
    unlockSeekEnabled = localStorage.getItem("lms_bd_unlock_seek") !== "0";
  } catch {}

  let bypassGuard = false;
  let desiredPlaybackRate = null;
  let lastTrustedNonVideoActionTs = 0;

  const isEditableElement = (el) => {
    if (!el) return false;
    const tag = String(el.tagName || "").toUpperCase();
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(el.isContentEditable);
  };

  const EXT_UI_HOST_IDS = new Set([
    "lms-breakdown-inspector-host",
    "lms-breakdown-pinned-host",
    "lms-breakdown-status-pill",
  ]);

  const isExtensionUiTarget = (target) => {
    if (!target) return false;
    if (EXT_UI_HOST_IDS.has(target.id)) return true;
    try {
      if (typeof target.closest === "function") {
        return Boolean(target.closest("#lms-breakdown-inspector-host, #lms-breakdown-pinned-host, #lms-breakdown-status-pill"));
      }
    } catch {}
    return false;
  };

  const recordTrustedAction = (ev) => {
    if (!ev || !ev.isTrusted) return;
    if (isExtensionUiTarget(ev.target)) return;
    if (ev.type === "keydown") {
      if (isEditableElement(document.activeElement) || isEditableElement(ev.target)) return;
      lastTrustedNonVideoActionTs = Date.now();
      return;
    }
    if (typeof HTMLMediaElement === "function" && ev.target instanceof HTMLMediaElement) return;
    lastTrustedNonVideoActionTs = Date.now();
  };

  for (const evtName of ["pointerdown", "mousedown", "click", "keydown"]) {
    window.addEventListener(evtName, recordTrustedAction, true);
  }

  const mediaMeta = new WeakMap();
  const getMediaMeta = (el) => {
    let meta = mediaMeta.get(el);
    if (!meta) {
      meta = { lastKnownTime: 0, lastForwardSeekTs: 0, inSeekingEvent: false };
      mediaMeta.set(el, meta);
    }
    return meta;
  };

  let lastSyncedPath = "";
  let lastSyncedMax = 0;

  function resetSyncIfPathChanged() {
    try {
      const path = typeof location !== "undefined" && location ? String(location.pathname || "") : "";
      if (path !== lastSyncedPath) {
        lastSyncedPath = path;
        lastSyncedMax = 0;
      }
    } catch {}
  }

  function findReactVideoControllers() {
    const found = new Set();
    try {
      const targets = document.querySelectorAll(
        "iframe[src*='youtube.com'], iframe[src*='youtu.be'], iframe[src*='youtube-nocookie.com'], video",
      );
      for (const target of targets) {
        let cur = target;
        for (let depth = 0; cur && depth < 12; depth++, cur = cur.parentElement) {
          let fiberKey = "";
          try {
            const keys = Object.keys(cur);
            for (let ki = 0; ki < keys.length; ki++) {
              if (keys[ki].startsWith("__reactFiber$")) {
                fiberKey = keys[ki];
                break;
              }
            }
          } catch {}
          if (!fiberKey) continue;
          let fiber = cur[fiberKey];
          for (let f = 0; fiber && f < 25; f++, fiber = fiber.return) {
            let st = fiber.memoizedState;
            for (let s = 0; st && s < 60; s++, st = st.next) {
              const ctrl = st.memoizedState && st.memoizedState.current;
              if (
                ctrl &&
                typeof ctrl === "object" &&
                typeof ctrl.setMaxAllowedTime === "function" &&
                typeof ctrl.seekTo === "function" &&
                typeof ctrl.pause === "function"
              ) {
                found.add(ctrl);
              }
            }
          }
        }
      }
    } catch {}
    return [...found];
  }

  function syncReactMaxAllowedTime(targetSec, force = false) {
    resetSyncIfPathChanged();
    const sec = Number(targetSec);
    if (!Number.isFinite(sec) || sec <= 0) return false;
    if (!force && sec <= lastSyncedMax + 0.8) return false;
    const ctrls = findReactVideoControllers();
    if (ctrls.length === 0) return false;
    for (const ctrl of ctrls) {
      try {
        ctrl.setMaxAllowedTime(sec);
      } catch {}
    }
    lastSyncedMax = Math.max(lastSyncedMax, sec);
    emitBridgeEvent("react_max_synced", { sec: Math.round(sec * 100) / 100, force, count: ctrls.length });
    return true;
  }

  let origCtGet = null;
  let origCtSet = null;
  let origRateGet = null;
  let origRateSet = null;

  if (typeof HTMLMediaElement !== "undefined" && HTMLMediaElement.prototype) {
    const ctDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "currentTime");
    if (ctDesc && typeof ctDesc.get === "function" && typeof ctDesc.set === "function" && ctDesc.configurable !== false) {
      origCtGet = ctDesc.get;
      origCtSet = ctDesc.set;

      document.addEventListener(
        "seeking",
        (ev) => {
          if (!(ev.target instanceof HTMLMediaElement)) return;
          const meta = getMediaMeta(ev.target);
          try {
            const cur = Number(origCtGet.call(ev.target));
            if (Number.isFinite(cur) && cur > meta.lastKnownTime + 1.0) {
              meta.lastForwardSeekTs = Date.now();
              if (unlockSeekEnabled) {
                syncReactMaxAllowedTime(cur, true);
              }
            }
          } catch {}
          meta.inSeekingEvent = true;
          setTimeout(() => {
            meta.inSeekingEvent = false;
          }, 0);
        },
        true,
      );

      document.addEventListener(
        "timeupdate",
        (ev) => {
          if (!(ev.target instanceof HTMLMediaElement)) return;
          const meta = getMediaMeta(ev.target);
          try {
            const cur = Number(origCtGet.call(ev.target));
            if (Number.isFinite(cur) && cur >= meta.lastKnownTime - 0.5) {
              meta.lastKnownTime = cur;
            }
          } catch {}
        },
        true,
      );

      Object.defineProperty(HTMLMediaElement.prototype, "currentTime", {
        configurable: true,
        enumerable: ctDesc.enumerable ?? true,
        get() {
          return origCtGet.call(this);
        },
        set(val) {
          if (!unlockSeekEnabled || bypassGuard) {
            return origCtSet.call(this, val);
          }
          const cur = Number(origCtGet.call(this));
          const num = Number(val);
          if (!Number.isFinite(num)) {
            return origCtSet.call(this, val);
          }
          const meta = getMediaMeta(this);
          const now = Date.now();
          const isBackwardSnap = Number.isFinite(cur) && num < cur - 1.0;
          const recentForwardSeek = now - meta.lastForwardSeekTs < 2500;
          const fromUserCustomUi =
            lastTrustedNonVideoActionTs > 0 && now - lastTrustedNonVideoActionTs < 350 && !meta.inSeekingEvent;

          if (isBackwardSnap && (meta.inSeekingEvent || recentForwardSeek || !fromUserCustomUi)) {
            if (Number.isFinite(cur)) syncReactMaxAllowedTime(cur, true);
            emitBridgeEvent("html5_seek_blocked", { cur: Math.round(cur * 100) / 100, requested: Math.round(num * 100) / 100 });
            return;
          }
          if (Number.isFinite(cur) && num > cur + 1.0) {
            meta.lastForwardSeekTs = now;
          }
          return origCtSet.call(this, num);
        },
      });
    }

    const rateDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "playbackRate");
    if (rateDesc && typeof rateDesc.get === "function" && typeof rateDesc.set === "function" && rateDesc.configurable !== false) {
      origRateGet = rateDesc.get;
      origRateSet = rateDesc.set;

      Object.defineProperty(HTMLMediaElement.prototype, "playbackRate", {
        configurable: true,
        enumerable: rateDesc.enumerable ?? true,
        get() {
          return origRateGet.call(this);
        },
        set(val) {
          if (unlockSeekEnabled && !bypassGuard && desiredPlaybackRate !== null && Number(val) === 1 && desiredPlaybackRate !== 1) {
            return;
          }
          return origRateSet.call(this, val);
        },
      });
    }
  }

  const ytPlayers = new Set();
  const ytMeta = new WeakMap();
  const getYtMeta = (player) => {
    let meta = ytMeta.get(player);
    if (!meta) {
      meta = { lastKnownTime: 0, lastForwardSeekTs: 0 };
      ytMeta.set(player, meta);
    }
    return meta;
  };

  const markFlag = (obj, prop) => {
    try {
      Object.defineProperty(obj, prop, { value: true, configurable: true });
    } catch {
      try {
        obj[prop] = true;
      } catch {}
    }
  };

  function wrapYtSeekToFn(origSeekTo) {
    if (typeof origSeekTo !== "function" || origSeekTo.__lmsBdSeekWrapped) return origSeekTo;
    const wrappedSeekTo = function (seconds, allowSeekAhead) {
      if (unlockSeekEnabled && !bypassGuard) {
        const target = Number(seconds);
        let cur = NaN;
        try {
          cur = typeof this.getCurrentTime === "function" ? Number(this.getCurrentTime()) : NaN;
        } catch {}
        const meta = getYtMeta(this);
        const now = Date.now();
        if (Number.isFinite(cur) && cur > meta.lastKnownTime + 1.5) {
          meta.lastForwardSeekTs = now;
        }
        const isBackwardSnap = Number.isFinite(cur) && Number.isFinite(target) && target < cur - 1.5;
        const recentForwardSeek = now - meta.lastForwardSeekTs < 3000;
        const fromUserHostUi = lastTrustedNonVideoActionTs > 0 && now - lastTrustedNonVideoActionTs < 350;
        if (isBackwardSnap && (recentForwardSeek || !fromUserHostUi)) {
          if (Number.isFinite(cur)) syncReactMaxAllowedTime(cur, true);
          emitBridgeEvent("yt_seek_blocked", { cur: Math.round(cur * 100) / 100, requested: Math.round(target * 100) / 100 });
          return;
        }
        if (Number.isFinite(cur) && Number.isFinite(target) && target > cur + 1.5) {
          meta.lastForwardSeekTs = now;
        }
      }
      return origSeekTo.apply(this, arguments);
    };
    markFlag(wrappedSeekTo, "__lmsBdSeekWrapped");
    return wrappedSeekTo;
  }

  function patchYtPlayerInstance(player) {
    if (!player || typeof player !== "object") return;
    ytPlayers.add(player);

    if (typeof player.seekTo === "function") {
      if (!player.seekTo.__lmsBdSeekWrapped) {
        const wrapped = wrapYtSeekToFn(player.seekTo);
        try {
          player.seekTo = wrapped;
        } catch {
          try {
            Object.defineProperty(player, "seekTo", {
              value: wrapped,
              writable: true,
              configurable: true,
              enumerable: true,
            });
          } catch {}
        }
      }
      return;
    }

    if (!player.__lmsBdSeekTrapInstalled) {
      markFlag(player, "__lmsBdSeekTrapInstalled");
      let currentSeekTo = player.seekTo;
      try {
        Object.defineProperty(player, "seekTo", {
          configurable: true,
          enumerable: true,
          get() {
            return currentSeekTo;
          },
          set(fn) {
            currentSeekTo = typeof fn === "function" ? wrapYtSeekToFn(fn) : fn;
          },
        });
      } catch {}
    }
  }

  function wrapYtPlayerCtor(OrigPlayer) {
    if (typeof OrigPlayer !== "function" || OrigPlayer.__lmsBdWrapped) return OrigPlayer;

    const WrappedYTPlayer = function (el, config) {
      let nextCfg = config;
      let instance = null;
      if (config && typeof config === "object") {
        nextCfg = { ...config };
        if (unlockSeekEnabled) {
          nextCfg.playerVars = { ...(config.playerVars || {}), controls: 1, disablekb: 0 };
        }
        const origEvents = config.events || {};
        const origOnReady = origEvents.onReady;
        const origOnStateChange = origEvents.onStateChange;
        nextCfg.events = {
          ...origEvents,
          onReady(ev) {
            const p = ev?.target || instance;
            patchYtPlayerInstance(p);
            if (unlockSeekEnabled && desiredPlaybackRate !== null && p && typeof p.setPlaybackRate === "function") {
              try {
                p.setPlaybackRate(Math.min(2, desiredPlaybackRate));
              } catch {}
            }
            if (typeof origOnReady === "function") {
              return origOnReady.apply(this, arguments);
            }
          },
          onStateChange(ev) {
            const p = ev?.target || instance;
            patchYtPlayerInstance(p);
            if (p && typeof p.getCurrentTime === "function") {
              try {
                const cur = Number(p.getCurrentTime());
                const meta = getYtMeta(p);
                if (Number.isFinite(cur)) {
                  if (cur > meta.lastKnownTime + 1.5) {
                    meta.lastForwardSeekTs = Date.now();
                    if (unlockSeekEnabled) {
                      syncReactMaxAllowedTime(cur, true);
                    }
                  }
                  if (cur >= meta.lastKnownTime - 0.5) {
                    meta.lastKnownTime = cur;
                  }
                }
              } catch {}
            }
            if (typeof origOnStateChange === "function") {
              return origOnStateChange.apply(this, arguments);
            }
          },
        };
      }
      instance = new OrigPlayer(el, nextCfg);
      patchYtPlayerInstance(instance);
      return instance;
    };

    WrappedYTPlayer.prototype = OrigPlayer.prototype;
    try {
      for (const key of Object.getOwnPropertyNames(OrigPlayer)) {
        if (key === "prototype" || key === "length" || key === "name" || key === "arguments" || key === "caller") continue;
        if (!Object.prototype.hasOwnProperty.call(WrappedYTPlayer, key)) {
          const desc = Object.getOwnPropertyDescriptor(OrigPlayer, key);
          if (desc) Object.defineProperty(WrappedYTPlayer, key, desc);
        }
      }
    } catch {}
    markFlag(WrappedYTPlayer, "__lmsBdWrapped");
    return WrappedYTPlayer;
  }

  function hookYtObject(ytObj) {
    if (!ytObj || typeof ytObj !== "object" || ytObj.__lmsBdYtHooked) return;
    markFlag(ytObj, "__lmsBdYtHooked");

    let currentPlayer = typeof ytObj.Player === "function" ? wrapYtPlayerCtor(ytObj.Player) : ytObj.Player;
    try {
      Object.defineProperty(ytObj, "Player", {
        configurable: true,
        enumerable: true,
        get() {
          return currentPlayer;
        },
        set(v) {
          currentPlayer = typeof v === "function" ? wrapYtPlayerCtor(v) : v;
        },
      });
    } catch {
      if (typeof ytObj.Player === "function") {
        ytObj.Player = wrapYtPlayerCtor(ytObj.Player);
      }
    }
  }

  try {
    let currentYT = window.YT;
    hookYtObject(currentYT);
    Object.defineProperty(window, "YT", {
      configurable: true,
      enumerable: true,
      get() {
        return currentYT;
      },
      set(v) {
        currentYT = v;
        hookYtObject(currentYT);
      },
    });
  } catch {}

  function getActiveYtPlayer() {
    let active = null;
    for (const p of [...ytPlayers]) {
      try {
        const ifr = typeof p.getIframe === "function" ? p.getIframe() : null;
        if (ifr && ifr.isConnected === false) {
          ytPlayers.delete(p);
          continue;
        }
        if (typeof p.getDuration === "function") {
          active = p;
        }
      } catch {
        ytPlayers.delete(p);
      }
    }
    return active;
  }

  function clampSeekTarget(target, duration) {
    const dur = Number(duration);
    if (Number.isFinite(dur) && dur > 0) {
      return Math.max(0, Math.min(Math.max(0, dur - 0.5), target));
    }
    return Math.max(0, target);
  }

  function handleVideoCommand(action, value, reqId) {
    if (action && action !== "getState") {
      emitBridgeEvent("video_cmd", { action, value: value ?? null });
    }
    bypassGuard = true;
    try {
      const video = document.querySelector("video");
      if (action === "getState") {
        let state = {
          found: false,
          type: "",
          currentTime: 0,
          duration: 0,
          playbackRate: desiredPlaybackRate ?? 1,
          isPlaying: false,
        };
        if (video && origCtGet && origRateGet) {
          state = {
            found: true,
            type: "html5",
            currentTime: Number(origCtGet.call(video)) || 0,
            duration: Number(video.duration) || 0,
            playbackRate: Number(origRateGet.call(video)) || 1,
            isPlaying: !video.paused,
          };
        } else {
          const yt = getActiveYtPlayer();
          if (yt) {
            let cur = 0;
            let dur = 0;
            let rate = 1;
            let isPlaying = false;
            try {
              cur = typeof yt.getCurrentTime === "function" ? Number(yt.getCurrentTime()) || 0 : 0;
            } catch {}
            try {
              dur = typeof yt.getDuration === "function" ? Number(yt.getDuration()) || 0 : 0;
            } catch {}
            try {
              rate = typeof yt.getPlaybackRate === "function" ? Number(yt.getPlaybackRate()) || 1 : desiredPlaybackRate ?? 1;
            } catch {}
            try {
              isPlaying = typeof yt.getPlayerState === "function" && yt.getPlayerState() === 1;
            } catch {}
            state = {
              found: true,
              type: "youtube",
              currentTime: cur,
              duration: dur,
              playbackRate: rate,
              isPlaying,
            };
          }
        }
        window.postMessage({ source: "LMS_BD_VIDEO_STATE", reqId, state }, "*");
        return;
      }

      if (video && origCtGet && origCtSet) {
        const cur = Number(origCtGet.call(video)) || 0;
        const dur = Number(video.duration);
        if (action === "seekDelta") {
          const target = clampSeekTarget(cur + Number(value || 0), dur);
          const meta = getMediaMeta(video);
          meta.lastForwardSeekTs = Date.now();
          meta.lastKnownTime = target;
          syncReactMaxAllowedTime(target, true);
          origCtSet.call(video, target);
        } else if (action === "seekPercent" && Number.isFinite(dur) && dur > 0) {
          const pct = Math.max(0, Math.min(0.995, Number(value || 0)));
          const target = clampSeekTarget(dur * pct, dur);
          const meta = getMediaMeta(video);
          meta.lastForwardSeekTs = Date.now();
          meta.lastKnownTime = target;
          syncReactMaxAllowedTime(target, true);
          origCtSet.call(video, target);
        } else if (action === "setRate" && origRateSet) {
          const rate = Math.max(0.5, Math.min(4, Number(value) || 1));
          desiredPlaybackRate = rate;
          origRateSet.call(video, rate);
        } else if (action === "ensurePlaying") {
          if (Number(value) > 0) {
            desiredPlaybackRate = Math.max(0.5, Math.min(4, Number(value)));
            if (origRateSet) origRateSet.call(video, desiredPlaybackRate);
          }
          if (video.paused && typeof video.play === "function") {
            const pr = video.play();
            if (pr && typeof pr.catch === "function") {
              pr.catch(() => {
                try {
                  video.muted = true;
                  video.play()?.catch?.(() => {});
                } catch {}
              });
            }
          }
        }
        return;
      }

      const yt = getActiveYtPlayer();
      if (yt) {
        const cur = typeof yt.getCurrentTime === "function" ? Number(yt.getCurrentTime()) || 0 : 0;
        const dur = typeof yt.getDuration === "function" ? Number(yt.getDuration()) : NaN;
        if (action === "seekDelta" && typeof yt.seekTo === "function") {
          const target = clampSeekTarget(cur + Number(value || 0), dur);
          if (target > cur + 1.0) {
            const meta = getYtMeta(yt);
            meta.lastForwardSeekTs = Date.now();
            meta.lastKnownTime = target;
          }
          syncReactMaxAllowedTime(target, true);
          yt.seekTo(target, true);
        } else if (action === "seekPercent" && Number.isFinite(dur) && dur > 0 && typeof yt.seekTo === "function") {
          const pct = Math.max(0, Math.min(0.995, Number(value || 0)));
          const target = clampSeekTarget(dur * pct, dur);
          if (target > cur + 1.0) {
            const meta = getYtMeta(yt);
            meta.lastForwardSeekTs = Date.now();
            meta.lastKnownTime = target;
          }
          syncReactMaxAllowedTime(target, true);
          yt.seekTo(target, true);
        } else if (action === "setRate") {
          const rate = Math.max(0.5, Math.min(4, Number(value) || 1));
          desiredPlaybackRate = rate;
          if (typeof yt.setPlaybackRate === "function") {
            try {
              yt.setPlaybackRate(Math.min(2, rate));
            } catch {}
          }
        } else if (action === "ensurePlaying") {
          if (Number(value) > 0) {
            desiredPlaybackRate = Math.max(0.5, Math.min(4, Number(value)));
            if (typeof yt.setPlaybackRate === "function") {
              try {
                yt.setPlaybackRate(Math.min(2, desiredPlaybackRate));
              } catch {}
            }
          }
          let state = -1;
          try {
            state = typeof yt.getPlayerState === "function" ? yt.getPlayerState() : -1;
          } catch {}
          if (state !== 1 && state !== 3 && typeof yt.playVideo === "function") {
            try {
              yt.playVideo();
            } catch {}
          }
        }
        return;
      }

      const ytIframe = document.querySelector("iframe[src*='youtube.com'], iframe[src*='youtu.be']");
      if (ytIframe && ytIframe.contentWindow) {
        if (action === "seekDelta") {
          ytIframe.contentWindow.postMessage(
            JSON.stringify({ event: "command", func: "seekTo", args: [Math.max(0, Number(value || 0)), true] }),
            "*",
          );
        } else if (action === "setRate") {
          const rate = Math.max(0.5, Math.min(4, Number(value) || 1));
          desiredPlaybackRate = rate;
          ytIframe.contentWindow.postMessage(
            JSON.stringify({ event: "command", func: "setPlaybackRate", args: [Math.min(2, rate)] }),
            "*",
          );
        } else if (action === "ensurePlaying") {
          if (Number(value) > 0) {
            desiredPlaybackRate = Math.max(0.5, Math.min(4, Number(value)));
            ytIframe.contentWindow.postMessage(
              JSON.stringify({ event: "command", func: "setPlaybackRate", args: [Math.min(2, desiredPlaybackRate)] }),
              "*",
            );
          }
          ytIframe.contentWindow.postMessage(
            JSON.stringify({ event: "command", func: "playVideo", args: [] }),
            "*",
          );
        }
      }
    } finally {
      bypassGuard = false;
    }
  }

  function getCapturedLessonsMap() {
    if (!(window.__lmsBdCapturedLessons instanceof Map)) {
      window.__lmsBdCapturedLessons = new Map();
    }
    return window.__lmsBdCapturedLessons;
  }

  function extractLessonsFromData(node, sessionLabel = "", depth = 0, seen = new WeakSet(), inLessonsList = false) {
    if (!node || typeof node !== "object" || depth > 10) return;
    if (seen.has(node)) return;
    seen.add(node);

    if (Array.isArray(node)) {
      for (const item of node) {
        extractLessonsFromData(item, sessionLabel, depth + 1, seen, inLessonsList);
      }
      return;
    }

    if (node.$$typeof || node.nodeType) return;

    const rawTitle = typeof node.title === "string"
      ? node.title
      : (typeof node.name === "string" ? node.name : (typeof node.sessionName === "string" ? node.sessionName : ""));
    let nextSession = sessionLabel;
    if (
      Array.isArray(node.lessons) ||
      typeof node.sessionNumber === "number" ||
      /^\s*(bu[oôổ]i|session)\s*\d+/i.test(rawTitle)
    ) {
      if (node.sessionNumber != null && !/bu[oôổ]i/i.test(rawTitle)) {
        nextSession = `Buổi ${node.sessionNumber}${rawTitle ? ` - ${rawTitle}` : ""}`;
      } else if (rawTitle) {
        nextSession = rawTitle;
      } else if (node.n != null) {
        nextSession = `Buổi ${node.n}`;
      }
    }

    const isContainer =
      Array.isArray(node.lessons) ||
      Array.isArray(node.sessions) ||
      Array.isArray(node.chapters) ||
      Array.isArray(node.modules) ||
      Boolean(node.courseId && !node.lessonId && !inLessonsList);

    if (!isContainer && (inLessonsList || typeof node.lessonId === "string")) {
      const lid = String(node.lessonId || node.id || node._id || "").trim();
      if (lid) {
        const map = getCapturedLessonsMap();
        const prev = map.get(lid) || {
          lessonId: lid,
          sessionLabel: "",
          lessonName: "",
          status: "",
        };
        const title = String(node.lessonName || node.title || node.name || "").trim();
        const status = String(node.status || "").trim().toLowerCase();
        map.set(lid, {
          lessonId: lid,
          sessionLabel: String(node.sessionLabel || nextSession || prev.sessionLabel || "").trim(),
          lessonName: title || prev.lessonName,
          status: status || prev.status,
        });
      }
    }

    const lessonKeys = new Set(["lessons", "lessonList"]);
    const skipKeys = new Set(["return", "child", "sibling", "stateNode", "_owner", "ref", "children", "alternate"]);
    for (const [k, v] of Object.entries(node)) {
      if (!v || typeof v !== "object" || skipKeys.has(k) || k.startsWith("__react")) continue;
      extractLessonsFromData(v, nextSession, depth + 1, seen, lessonKeys.has(k));
    }
  }

  function discoverLessonsFromReactFiber() {
    try {
      const seenObjs = new WeakSet();
      const els = document.querySelectorAll("main, header, aside, [id='__next'], body > div");
      for (const el of els) {
        const fiberKey = Object.keys(el).find(
          (k) => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$"),
        );
        if (!fiberKey) continue;
        let fiber = el[fiberKey];
        let hop = 0;
        while (fiber && hop++ < 45) {
          const props = fiber.memoizedProps;
          if (props && typeof props === "object") {
            for (const key of ["sessions", "curriculum", "lessons", "course", "data"]) {
              if (props[key] && typeof props[key] === "object") {
                extractLessonsFromData(props[key], "", 0, seenObjs, key === "lessons");
              }
            }
          }
          let hook = fiber.memoizedState;
          let hookSteps = 0;
          while (hook && typeof hook === "object" && hookSteps++ < 50) {
            const ms = hook.memoizedState;
            if (ms && typeof ms === "object") {
              if (Array.isArray(ms) || ms.sessions || ms.curriculum || ms.lessons || ms.data || ms.course) {
                extractLessonsFromData(ms, "", 0, seenObjs, false);
              }
            }
            hook = hook.next;
          }
          fiber = fiber.return;
        }
      }
    } catch {}
    return Array.from(getCapturedLessonsMap().values());
  }

  window.addEventListener("message", (ev) => {
    if (
      unlockSeekEnabled &&
      /^https:\/\/(www\.)?youtube(-nocookie)?\.com$/i.test(ev.origin || "") &&
      typeof ev.data === "string" &&
      ev.data.includes("infoDelivery") &&
      ev.data.includes("currentTime")
    ) {
      try {
        const parsed = JSON.parse(ev.data);
        const ct = Number(parsed?.info?.currentTime);
        if (Number.isFinite(ct) && ct > 0) {
          syncReactMaxAllowedTime(ct);
        }
      } catch {}
    }
    if (ev.source !== window || !ev.data) return;
    if (ev.data.source === "LMS_BD_SET_UNLOCK_SEEK") {
      unlockSeekEnabled = Boolean(ev.data.enabled);
    } else if (ev.data.source === "LMS_BD_VIDEO_CMD") {
      handleVideoCommand(ev.data.action, ev.data.value, ev.data.reqId);
    } else if (ev.data.source === "LMS_BD_DISCOVER_LESSONS") {
      const lessons = discoverLessonsFromReactFiber();
      window.postMessage(
        {
          source: "LMS_BD_DISCOVER_LESSONS_RESULT",
          reqId: ev.data.reqId,
          lessons,
        },
        "*",
      );
    }
  });
})();
