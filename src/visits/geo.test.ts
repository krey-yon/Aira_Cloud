import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installDatabase, visitorIp } from "./geo";

test("only explicitly trusted sources can override the peer", () => {
  const headers = new Headers({
    "cf-connecting-ip": "::ffff:8.8.8.8",
    "x-forwarded-for": "9.9.9.9, 1.1.1.1, 10.0.0.1",
  });
  expect(visitorIp(headers, "2606:4700:4700::1111", false, 0)).toBe("2606:4700:4700::1111");
  expect(visitorIp(headers, undefined, true, 0)).toBe("8.8.8.8");
  expect(visitorIp(headers, undefined, false, 2)).toBe("1.1.1.1");
  for (const hops of [1, 4, -1, NaN]) expect(visitorIp(headers, undefined, false, hops)).toBeUndefined();
  for (const ip of ["127.0.0.1", "::1", "192.168.1.1", "::ffff:10.0.0.1", "invalid"]) {
    expect(visitorIp(headers, ip, false, 0)).toBeUndefined();
  }
});

test("a corrupt database update cannot replace the existing file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "aira-geo-"));
  const path = join(dir, "GeoLite2-City.mmdb");
  try {
    await Bun.write(path, "previous");
    const archive = new Bun.Archive({ "release/GeoLite2-City.mmdb": "bad database" });
    await expect(installDatabase(path, await (await archive.blob()).arrayBuffer())).rejects.toThrow();
    expect(await Bun.file(path).text()).toBe("previous");
  } finally {
    await rm(dir, { recursive: true });
  }
});
