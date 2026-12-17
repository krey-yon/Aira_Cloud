import { expect, test } from "bun:test";
import { createVisitHandler } from "./visits";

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
