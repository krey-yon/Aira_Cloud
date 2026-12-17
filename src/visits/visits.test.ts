import { expect, test } from "bun:test";
import { createVisitHandler, createVisitIngestHandler } from "./visits";

const origin = "https://example.com";
function visit(site = origin, city = "S%C3%A3o%20Paulo") {
  return new Request("https://aira.example/v1/visits", {
    method: "POST",
    headers: { origin: site, "cf-ipcountry": "BR", "cf-ipcity": city },
  });
}

test("only listed sites can send and location requires explicit trust", async () => {
  const titles: string[] = [];
  const send = async ({ title }: { title: string }) => {
    titles.push(title);
    return { ok: true as const };
  };
  const handle = createVisitHandler(origin, true, send);
  expect((await handle(visit(origin + ".invalid"))).status).toBe(403);
  expect((await createVisitHandler("", true, send)(visit())).status).toBe(403);
  expect((await handle(visit())).status).toBe(204);
  await handle(visit(origin, "%0AInjected"));
  await createVisitHandler(origin, false, send)(visit());
  expect(titles).toEqual([
    "Someone from São Paulo, Brazil visited example.com",
    "Someone from Brazil visited example.com",
    "Someone visited example.com",
  ]);
});

test("limits bursts and hourly volume, then recovers", async () => {
  let time = 0;
  const handle = createVisitHandler(origin, false, async () => ({ ok: true }), () => time);
  for (let minute = 0; minute < 6; minute++) {
    for (let i = 0; i < 10; i++) expect((await handle(visit())).status).toBe(204);
    expect((await handle(visit())).status).toBe(429);
    time += 60000;
  }
  expect((await handle(visit())).status).toBe(429);
  time = 3600000;
  expect((await handle(visit())).status).toBe(204);
});

test("tracker sends one bodyless POST per active tab session", async () => {
  const run = new Function("document", "sessionStorage", "fetch", await Bun.file(
    new URL("./tracker.js", import.meta.url)
  ).text());
  const store = new Map();
  const storage = { getItem: store.get.bind(store), setItem: store.set.bind(store) };
  const calls: unknown[] = [];
  const load = () => run({ currentScript: { src: "https://aira.example/visit.js" } },
    storage, async (url: URL, options: RequestInit) => {
      calls.push([url.href, options.method, options.credentials, options.body]);
      return { ok: true };
    });
  load();
  load();
  expect(calls).toEqual([["https://aira.example/v1/visits", "POST", "omit", undefined]]);
  store.set("aira.visit.v1", "1");
  load();
  expect(calls).toHaveLength(2);
});

const ingestPayload = {
  event: "visit",
  site: origin,
  path: "/pricing",
  referrer: "https://google.com/",
  visitor: {
    country: "BR", region: "SP", city: "São Paulo", continent: "SA",
    timezone: "America/Sao_Paulo", latitude: -23.55, longitude: -46.63,
  },
  agent: {
    ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    browser: "Chrome", browser_version: "131.0.0.0",
    os: "macOS", os_version: "10.15.7", device_type: "desktop",
  },
  edge: { colo: "GRU" },
};

function ingest(body: unknown, secret = "shared-secret", site = origin) {
  return new Request("https://aira.example/v1/visits/ingest", {
    method: "POST",
    headers: { authorization: `Bearer ${secret}`, "content-type": "application/json", origin: site },
    body: JSON.stringify(body),
  });
}

test("worker ingest requires the shared secret and an allowlisted site", async () => {
  const sent: { title: string; body: string }[] = [];
  const send = async (msg: { title: string; body: string }) => {
    sent.push(msg);
    return { ok: true as const };
  };
  const handle = createVisitIngestHandler({ origins: origin, secret: "shared-secret" }, send);

  expect((await handle(ingest(ingestPayload, "wrong"))).status).toBe(401);
  expect((await handle(ingest({ ...ingestPayload, site: "https://evil.example" }))).status).toBe(403);
  expect(
    (await createVisitIngestHandler({ origins: origin, secret: "" }, send)(ingest(ingestPayload))).status,
  ).toBe(503);

  const badJson = new Request("https://aira.example/v1/visits/ingest", {
    method: "POST", headers: { authorization: "Bearer shared-secret" }, body: "not json",
  });
  expect((await handle(badJson)).status).toBe(400);

  expect((await handle(ingest(ingestPayload))).status).toBe(204);
  expect(sent).toHaveLength(1);
  expect(sent[0]!.title).toBe("Someone from São Paulo, SP, Brazil visited example.com");
  expect(sent[0]!.body).toContain("Page: /pricing");
  expect(sent[0]!.body).toContain("Device: Chrome 131.0.0.0 on macOS 10.15.7 · desktop");
  expect(sent[0]!.body).toContain("Approximate location: São Paulo, SP, Brazil (-23.55, -46.63) · America/Sao_Paulo");
});

test("worker ingest reports upstream mail failures", async () => {
  const handle = createVisitIngestHandler(
    { origins: origin, secret: "shared-secret" },
    async () => ({ ok: false as const, error: "Resend 500" }),
  );
  expect((await handle(ingest(ingestPayload))).status).toBe(502);
});
