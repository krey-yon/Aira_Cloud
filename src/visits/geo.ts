import { mkdir, rename, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";
import { open, type CityResponse, type Reader } from "maxmind";

export function visitorIp(headers: Headers, peer: string | undefined, cloudflare: boolean, hops: number) {
  // An explicitly trusted proxy must append the real client address to the chain.
  let address = peer;
  if (cloudflare) address = headers.get("cf-connecting-ip") ?? undefined;
  else if (hops !== 0) {
    if (!Number.isSafeInteger(hops) || hops < 1) return;
    address = headers.get("x-forwarded-for")?.split(",").at(-hops)?.trim();
  }
  if (!address || !isIP(address) || address.includes("%")) return;
  const ip = ipaddr.process(address);
  if (ip.range() === "unicast") return ip.toString();
}

const day = 86_400_000;

export async function installDatabase(path: string, archive: ArrayBuffer) {
  const files = await new Bun.Archive(archive).files("*/GeoLite2-City.mmdb");
  const file = files.values().next().value;
  if (!file || files.size !== 1) throw new Error("Missing city database");
  await mkdir(dirname(path), { recursive: true });
  const temp = path + "." + crypto.randomUUID();
  try {
    await Bun.write(temp, file);
    const db = await open<CityResponse>(temp);
    if (db.metadata.databaseType !== "GeoLite2-City") throw new Error("Unexpected database");
    await rename(temp, path);
    return db;
  } finally {
    await rm(temp, { force: true });
  }
}

export function createGeoLookup(env: NodeJS.ProcessEnv) {
  const path = env.GEOLITE_DB_PATH || "./data/GeoLite2-City.mmdb";
  const { MAXMIND_ACCOUNT_ID: account, MAXMIND_LICENSE_KEY: key } = env;
  let db: Reader<CityResponse> | undefined;
  let modified = 0;

  async function refresh() {
    try {
      const info = await stat(path).catch(() => null);
      if (info && info.mtimeMs !== modified) {
        try {
          db = await open<CityResponse>(path);
          modified = info.mtimeMs;
        } catch {
          console.warn("[visits] Cannot read city database");
        }
      }
      if (!account || !key || (db && Date.now() - modified < day)) return;
      const response = await fetch("https://download.maxmind.com/geoip/databases/GeoLite2-City/download?suffix=tar.gz", {
        headers: { Authorization: "Basic " + Buffer.from(account + ":" + key).toString("base64") },
        signal: AbortSignal.timeout(120_000),
      });
      if (!response.ok) throw new Error("Download failed");
      db = await installDatabase(path, await response.arrayBuffer());
      modified = (await stat(path)).mtimeMs;
    } catch {
      console.warn("[visits] GeoLite2 update failed, retaining previous location sources");
    }
  }

  // Keep downloads off the request path, including during a cold start.
  async function update() {
    await refresh();
    setTimeout(update, 6 * 3_600_000).unref();
  }
  void update();
  return (ip: string) => db?.get(ip);
}
