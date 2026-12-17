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

  fetch(endpoint, {
    method: "POST",
    credentials: "omit",
    referrerPolicy: "origin",
    keepalive: true,
  }).then(response => {
    if (!response.ok) throw new Error();
  }).catch(() => {
    try {
      if (sessionStorage.getItem(key) === String(now)) sessionStorage.removeItem(key);
    } catch {}
  });
})();
