import type { CityResponse } from "maxmind";
import { expect, test } from "bun:test";
import { createVisitHandler, createVisitIngestHandler } from "./visits";
import { createVisitTracker } from "./history";

const origin = "https://example.com";
function visit(site = origin, city = "S%C3%A3o%20Paulo") {
  return new Request("https://aira.example/v1/visits", {
    method: "POST",
    headers: { origin: site, "cf-ipcountry": "BR", "cf-ipcity": city },
  });
}

test("only listed sites can send and location requires explicit trust", async () => {
  const titles: string[] = [];
  const send = async ({ subject }: { subject: string }) => {
    titles.push(subject);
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
  let mail: { subject: string; html: string; text: string } | undefined;
  const handle = createVisitHandler(origin, true, async m => {
    mail = m;
    return { ok: true as const };
  }, Date.now, ip => {
    expect(ip).toBe("81.2.69.142");
    return {
      country: { iso_code: "GB", geoname_id: 1, names: { en: "United Kingdom" } },
      city: { geoname_id: 2, names: { en: "London" } },
      subdivisions: [{ geoname_id: 3, iso_code: "ENG", names: { en: "England" } }],
      location: { latitude: 51.5074, longitude: -0.1278 },
    } as unknown as CityResponse;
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
  expect((await handle(req)).status).toBe(204);
  const all = mail!.text + "\n" + mail!.html;
  for (const value of ["London, England, United Kingdom", "mobile · iOS · Safari",
    "/plans", "example.org", "en-GB", "Europe/London", "390 × 844"]) {
    expect(all).toContain(value);
  }
  expect(all).not.toMatch(/81\.2\.69|Mozilla/);
  expect(mail!.subject).toBe("Someone from London, England, United Kingdom visited example.com");
  expect(mail!.html).toContain("static-maps.yandex.ru/1.x/");
  expect(mail!.html).toContain("ll=-0.1278,51.5074");
  expect(mail!.html).toContain("z=11");
  expect(mail!.html).toContain("City-level match");
});

test("map zoom follows the smallest location level available", async () => {
  const cases = [
    { subdivisions: [{ geoname_id: 1, iso_code: "MH", names: { en: "Maharashtra" } }], zoom: 7, label: "Region-level match" },
    { country: { iso_code: "IN", geoname_id: 1, names: { en: "India" } }, zoom: 4, label: "Country-level match" },
  ];
  for (const entry of cases) {
    let html = "";
    const handle = createVisitHandler(origin, false, async m => {
      html = m.html;
      return { ok: true as const };
    }, Date.now, ip => {
      expect(ip).toBe("81.2.69.142");
      return { ...entry, country: entry.country ?? { iso_code: "IN", geoname_id: 2, names: { en: "India" } },
        location: { latitude: 19.076, longitude: 72.8777 } } as unknown as CityResponse;
    }, 1);
    const req = new Request("https://aira.example/v1/visits", {
      method: "POST", headers: { origin, "x-forwarded-for": "81.2.69.142" },
    });
    expect((await handle(req)).status).toBe(204);
    expect(html).toContain(`z=${entry.zoom}`);
    expect(html).toContain(entry.label);
  }
});

test("repeat visits from the same network become revisits with previous times", async () => {
  const tracker = createVisitTracker(":memory:", "secret");
  let time = Date.UTC(2026, 11, 27, 10, 0);
  const mails: { subject: string; html: string; text: string }[] = [];
  const handle = createVisitHandler(origin, true, async mail => {
    mails.push(mail);
    return { ok: true as const };
  }, () => time, undefined, 0, tracker);
  const req = () => new Request("https://aira.example/v1/visits", {
    method: "POST",
    headers: { origin, "cf-connecting-ip": "81.2.69.142", "cf-ipcountry": "IN" },
  });
  expect((await handle(req())).status).toBe(204);
  time += 2 * 3_600_000;
  expect((await handle(req())).status).toBe(204);
  expect((await handle(req())).status).toBe(204);
  expect(mails[0]!.subject).toBe("Someone from India visited example.com");
  expect(mails[0]!.text).toContain("Visit number: first visit");
  expect(mails[1]!.subject).toBe("Someone from India revisited example.com for the 2nd time");
  expect(mails[1]!.text).toContain("Visit number: 2nd visit (returning visitor)");
  expect(mails[1]!.text).toContain("27 Dec 2026 · 3:30 PM IST");
  expect(mails[1]!.html).toContain("Previous visit");
  expect(mails[2]!.subject).toBe("Someone from India revisited example.com for the 3rd time");
  expect(mails[2]!.html).toContain("REVISIT #3");
  expect(mails[2]!.text).toContain("Previous visits:");
  expect(mails[2]!.text).toContain("27 Dec 2026 · 5:30 PM IST");
  expect(mails[2]!.text).not.toContain("81.2.69.142");
  expect(mails[2]!.html).not.toContain("81.2.69.142");
});

test("local lookup uses the rightmost trusted proxy hop when no Cloudflare trust", async () => {
  let seen = "";
  let subject = "";
  const handle = createVisitHandler(origin, false, async m => {
    subject = m.subject;
    return { ok: true as const };
  }, Date.now, ip => {
    seen = ip;
    return {
      country: { iso_code: "DE", geoname_id: 1, names: { en: "Germany" } },
      city: { geoname_id: 2, names: { en: "Berlin" } },
      subdivisions: [],
    };
  }, 1);
  const req = new Request("https://aira.example/v1/visits", {
    method: "POST",
    headers: { origin, "x-forwarded-for": "9.9.9.9, 10.0.0.1, 81.2.69.142" },
  });
  expect((await handle(req)).status).toBe(204);
  expect(seen).toBe("81.2.69.142");
  expect(subject).toBe("Someone from Berlin, Germany visited example.com");
});

test("bad metadata and oversized payloads do not leak into alerts", async () => {
  const mails: { text: string; html: string }[] = [];
  const handle = createVisitHandler(origin, false, async mail => {
    mails.push(mail);
    return { ok: true as const };
  });
  for (const body of ["{", JSON.stringify({ path: "/?secret", referrer: "a\nb", timezone: "a\nb" }),
    JSON.stringify({ path: "/page", extra: "x".repeat(2048) })]) {
    expect((await handle(new Request(origin, { method: "POST", headers: { origin }, body }))).status).toBe(204);
  }
  expect(mails).toHaveLength(3);
  for (const mail of mails) {
    for (const part of [mail.text, mail.html]) {
      expect(part).toContain("Unavailable");
      expect(part).not.toContain("secret");
      expect(part).not.toContain("/page");
    }
  }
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
  const sent: { subject: string; text: string; html: string }[] = [];
  const send = async (msg: { subject: string; text: string; html: string }) => {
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
  for (const value of ["/pricing", "https://google.com/", "Chrome 131", "Cloudflare GRU", "America/Sao_Paulo"]) {
    expect(sent[0]!.html).toContain(value);
  }
  expect(sent[0]!.html).not.toContain(ingestPayload.agent.ua);
  expect(sent[0]!.subject).toBe("Someone from São Paulo, SP, Brazil visited example.com");
  expect(sent[0]!.text).toContain("Page: /pricing");
  expect(sent[0]!.text).toContain("Device: Chrome 131.0.0.0 on macOS 10.15.7 · desktop");
  expect(sent[0]!.text).toContain("Approximate location: São Paulo, SP, Brazil (-23.55, -46.63) · America/Sao_Paulo");
});

test("worker ingest reports upstream mail failures", async () => {
  const handle = createVisitIngestHandler(
    { origins: origin, secret: "shared-secret" },
    async () => ({ ok: false as const, error: "Resend 500" }),
  );
  expect((await handle(ingest(ingestPayload))).status).toBe(502);
});

test("visit alerts render the correct site, location and India time in both formats", async () => {
  for (const host of ["bitrok.tech", "xelio.me", "kreyon.in", "strivon.dev"]) {
    const site = "https://" + host;
    const handle = createVisitHandler(site, true, async ({ html, text }) => {
      for (const part of [html, text]) {
        expect(part).toContain(site);
        expect(part).toContain("São Paulo, Brazil");
        expect(part).toContain("18 Dec 2026 · 1:30 AM IST");
      }
      expect(html).toContain(`href="${site}"`);
      return { ok: true };
    }, () => Date.UTC(2026, 11, 17, 20));
    expect((await handle(visit(site))).status).toBe(204);
  }
});

test("untrusted headers never reach the email", async () => {
  const handle = createVisitHandler(origin, false, async ({ html, text }) => {
    for (const part of [html, text]) {
      expect(part).toContain("Unavailable");
      expect(part).not.toContain("Brazil");
    }
    return { ok: true };
  });
  expect((await handle(visit())).status).toBe(204);
});
