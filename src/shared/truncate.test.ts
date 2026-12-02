import { describe, expect, test } from "bun:test";

import { truncateMiddle } from "./truncate";

describe("truncateMiddle", () => {
  test("returns short text unchanged", () => {
    expect(truncateMiddle("canvas", 12)).toBe("canvas");
    expect(truncateMiddle("canvas", 6)).toBe("canvas");
  });

  test("keeps the start and the end", () => {
    expect(truncateMiddle("abcdefghij", 7)).toBe("abc…hij");
    expect(truncateMiddle("abcdefghij", 6)).toBe("abc…ij");
  });

  test("collapses when the limit is smaller than the ellipsis", () => {
    expect(truncateMiddle("abcdefghij", 1)).toBe("…");
    expect(truncateMiddle("abcdefghij", 0)).toBe("");
  });
});
