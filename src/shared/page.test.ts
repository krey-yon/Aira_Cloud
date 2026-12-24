import { describe, expect, test } from "bun:test";

import { pageCount } from "./page";

describe("pageCount", () => {
  test("exact multiples", () => {
    expect(pageCount(0, 10)).toBe(0);
    expect(pageCount(10, 10)).toBe(1);
    expect(pageCount(20, 10)).toBe(2);
  });

  test("rejects bad sizes", () => {
    expect(pageCount(11, 0)).toBe(0);
    expect(pageCount(-4, 10)).toBe(0);
    expect(pageCount(Number.NaN, 10)).toBe(0);
  });
});
