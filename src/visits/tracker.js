(() => {
  const endpoint = new URL("/v1/visits", document.currentScript.src);
  const key = "aira.visit.v1";
  const now = Date.now();
  try {
    const previous = Number(sessionStorage.getItem(key));
    sessionStorage.setItem(key, String(now));
    if (previous && now - previous < 30 * 60_000) return;
  } catch {
    // Storage may be disabled. The server still limits email volume.
  }

  const limit = (value, length) => String(value || "").slice(0, length);
  let referrer = "";
  try {
    const parsed = new URL(document.referrer);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      referrer = limit(parsed.hostname, 253);
    }
  } catch {}

  let timezone = "";
  try {
    timezone = limit(Intl.DateTimeFormat().resolvedOptions().timeZone, 64);
  } catch {}

  const payload = {
    path: limit(location.pathname, 256),
    referrer,
    language: limit(navigator.language, 35),
    timezone,
    width: Number.isFinite(screen.width) ? screen.width : 0,
    height: Number.isFinite(screen.height) ? screen.height : 0,
  };

  fetch(endpoint, {
    method: "POST",
    credentials: "omit",
    referrerPolicy: "origin",
    keepalive: true,
    headers: { "Content-Type": "text/plain;charset=UTF-8" },
    body: JSON.stringify(payload),
  }).then(response => {
    if (!response.ok) throw new Error();
  }).catch(() => {
    try {
      if (sessionStorage.getItem(key) === String(now)) sessionStorage.removeItem(key);
    } catch {}
  });
})();
