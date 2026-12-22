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

test("enriches partial Cloudflare data locally without emailing raw IP or UA", async () => {
  let message = "";
  const handle = createVisitHandler(origin, true, async mail => {
    message = JSON.stringify(mail);
    return { ok: true };
  }, Date.now, ip => {
    expect(ip).toBe("81.2.69.142");
    return {
      country: { iso_code: "GB", geoname_id: 1, names: { en: "United Kingdom" } },
      city: { geoname_id: 2, names: { en: "London" } },
      subdivisions: [{ geoname_id: 3, iso_code: "ENG", names: { en: "England" } }],
    };
  });
  const req = new Request(origin, {
    method: "POST",
    headers: {
      origin, "cf-connecting-ip": "81.2.69.142", "cf-ipcountry": "GB",
      "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 14_0 like Mac OS X) AppleWebKit/605.1.15 Version/14.0 Mobile/15E148 Safari/604.1",
    },
    body: JSON.stringify({ path: "/plans", referrer: "example.org", language: "en-GB",
      timezone: "Europe/London", width: 390, height: 844 }),
  });
  await handle(req);
  for (const value of ["London, England, United Kingdom", "mobile · iOS · Safari",
    "/plans", "example.org", "en-GB", "Europe/London", "390 × 844"]) {
    expect(message).toContain(value);
  }
  expect(message).not.toMatch(/81\.2\.69|Mozilla/);
});

test("bad metadata and oversized payloads do not leak into alerts", async () => {
  const bodies: string[] = [];
  const handle = createVisitHandler(origin, false, async mail => {
    bodies.push(mail.body);
    return { ok: true };
  });
  for (const body of ["{", JSON.stringify({ path: "/?secret", referrer: "a\nb", timezone: "a\nb" }),
    JSON.stringify({ path: "/page", extra: "x".repeat(2048) })]) {
    await handle(new Request(origin, { method: "POST", headers: { origin }, body }));
  }
  expect(bodies).toEqual(Array(3).fill("Visitor location unavailable."));
});
