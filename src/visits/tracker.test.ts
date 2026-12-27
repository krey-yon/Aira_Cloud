import { expect, test } from "bun:test";

const trackerScript = await Bun.file(new URL("./tracker.js", import.meta.url)).text();

function runTracker(options: {
  referrer?: string;
  pathname?: string;
  language?: string;
  timezone?: string;
  width?: number;
  height?: number;
} = {}) {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
  const calls: Array<[URL, RequestInit]> = [];
  const document = {
    currentScript: { src: "https://aira.example/visit.js" },
    referrer: options.referrer ?? "https://source.example/private/path?token=hidden#frag",
  };
  const intl = {
    DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone: options.timezone ?? "Asia/Kolkata" }) }),
  };
  const fetch = async (url: URL, request: RequestInit) => {
    calls.push([url, request]);
    return { ok: true };
  };
  const execute = new Function(
    "document", "sessionStorage", "fetch", "location", "navigator", "Intl", "screen",
    trackerScript,
  );
  return {
    load: () => execute(document, storage, fetch,
      { pathname: (options.pathname ?? "/pricing?email=private#details").split(/[?#]/, 1)[0] },
      { language: options.language ?? "en-GB" }, intl,
      { width: options.width ?? 1440, height: options.height ?? 900 }),
    calls,
    values,
  };
}

test("tracker sends bounded, privacy-safe visit metadata once per active tab session", () => {
  const tracker = runTracker();
  tracker.load();
  tracker.load();
  expect(tracker.calls).toHaveLength(1);
  const [url, request] = tracker.calls[0]!;
  expect(url.href).toBe("https://aira.example/v1/visits");
  expect(request.method).toBe("POST");
  expect(request.credentials).toBe("omit");
  expect(request.referrerPolicy).toBe("origin");
  expect(request.headers).toEqual({ "Content-Type": "text/plain;charset=UTF-8" });
  expect(JSON.parse(String(request.body))).toEqual({
    path: "/pricing?email=private#details".split(/[?#]/, 1)[0],
    referrer: "source.example",
    language: "en-GB",
    timezone: "Asia/Kolkata",
    width: 1440,
    height: 900,
  });
});

test("tracker drops query and fragment from path and rejects non-web referrers", () => {
  const tracker = runTracker({
    pathname: "/private/route?secret=abc#section",
    referrer: "javascript:alert(1)",
  });
  tracker.load();
  const body = JSON.parse(String(tracker.calls[0]![1].body));
  expect(body.path).toBe("/private/route");
  expect(body.referrer).toBe("");
});

test("tracker caps strings and sends only pathname, hostname, and screen dimensions", () => {
  const tracker = runTracker({
    pathname: `/${"p".repeat(3000)}?secret=abc`,
    referrer: `https://${"r".repeat(300)}.example/private?secret=abc`,
    language: "x".repeat(100),
    timezone: "z".repeat(100),
    width: 0,
    height: 0,
  });
  tracker.load();
  const body = JSON.parse(String(tracker.calls[0]![1].body));
  expect(body.path).toHaveLength(256);
  expect(body.referrer).toHaveLength(253);
  expect(body.language).toHaveLength(35);
  expect(body.timezone).toHaveLength(64);
  expect(body.width).toBe(0);
  expect(body.height).toBe(0);
});
