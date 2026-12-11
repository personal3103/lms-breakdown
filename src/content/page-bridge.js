(function () {
  "use strict";

  if (window.__lmsBdBridgeInstalled) return;
  window.__lmsBdBridgeInstalled = true;

  const origFetch = window.fetch;
  window.fetch = async function (input, init) {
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
    } catch {}
    return res;
  };
})();
