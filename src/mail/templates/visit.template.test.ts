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
