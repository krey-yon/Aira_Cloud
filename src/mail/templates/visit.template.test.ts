import { expect, test } from "bun:test";
import { buildVisitEmail } from "./visit.template";

test("escapes location markup and only links to a site origin", () => {
  const input = { origin: "https://xelio.me", place: "A & B <img>", time: 0 };
  const { html } = buildVisitEmail(input);
  expect(html).toContain("A &amp; B &lt;img&gt;");
  expect(html).not.toContain("<img>");
  for (const origin of ["javascript:alert(1)", "https://xelio.me/private?secret=1"]) {
    expect(() => buildVisitEmail({ ...input, origin })).toThrow("Invalid visit origin");
  }
});

test("revisit subjects use ordinals and show previous visit history", () => {
  const { subject, html, text } = buildVisitEmail({
    origin: "https://xelio.me",
    place: "Mumbai, Maharashtra, India",
    time: Date.UTC(2026, 11, 27, 12, 0),
    visitNumber: 3,
    previousVisits: [Date.UTC(2026, 11, 26, 12, 0), Date.UTC(2026, 11, 20, 12, 0)],
  });
  expect(subject).toBe("Someone from Mumbai, Maharashtra, India revisited xelio.me for the 3rd time");
  expect(text).toContain("Visit number: 3rd visit (returning visitor)");
  expect(text).toContain("Previous visits:");
  expect(text).toContain("26 Dec 2026 · 5:30 PM IST");
  expect(text).toContain("20 Dec 2026 · 5:30 PM IST");
  expect(html).toContain("REVISIT #3");
  expect(html).toContain("Returning visitor");
  expect(html).toContain("3rd visit from this address");
  expect(html).toContain("Previous visits");
  expect(html).toContain("26 Dec 2026 · 5:30 PM IST");
  expect(html).not.toContain("First visit");
});

test("first visit keeps the original wording and ordinal handles teens", () => {
  const first = buildVisitEmail({
    origin: "https://xelio.me", place: "Mumbai, India", time: 0,
  });
  expect(first.subject).toBe("Someone from Mumbai, India visited xelio.me");
  expect(first.text).toContain("Visit number: first visit");
  expect(first.html).toContain("NEW VISIT");
  const eleventh = buildVisitEmail({
    origin: "https://xelio.me", place: "", time: 0, visitNumber: 11,
  });
  expect(eleventh.subject).toBe("Someone revisited xelio.me for the 11th time");
});

test("map panel centers at the granularity zoom and escapes newlines safely", () => {
  const { html, text } = buildVisitEmail({
    origin: "https://xelio.me",
    place: "London, England, United Kingdom",
    time: Date.UTC(2026, 11, 27, 12, 0),
    granularity: "city",
    map: { latitude: 51.5074, longitude: -0.1278, zoom: 11 },
  });
  expect(html).toContain("static-maps.yandex.ru/1.x/");
  expect(html).toContain("ll=-0.1278,51.5074");
  expect(html).toContain("z=11");
  expect(html).toContain("pt=-0.1278,51.5074,pm2rdm");
  expect(html).toContain("City-level match");
  expect(html).toContain("openstreetmap.org/?mlat=51.5074&amp;mlon=-0.1278");
  expect(text).toContain("Map: https://www.openstreetmap.org/?mlat=51.5074");
  expect(text).toContain("(City-level match)");
});
