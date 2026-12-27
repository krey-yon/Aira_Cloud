import type { CityResponse } from "maxmind";
import { sendNotificationEmail } from "../mail/resend";
import { buildVisitEmail } from "../mail/templates/visit.template";
import { createGeoLookup, visitorIp } from "./geo";
import { visitDetails } from "./details";
import { getVisitTracker, type VisitTracker } from "./history";

const regions = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });

function placeName(value?: string) {
  return value && /^[\p{L}\p{M} .’'()-]{1,80}$/u.test(value) ? value.trim() : "";
}

export type VisitGranularity = "city" | "region" | "country";

export function zoomForGranularity(granularity: VisitGranularity) {
  return granularity === "city" ? 11 : granularity === "region" ? 7 : 4;
}

function location(headers: Headers, trusted: boolean, record?: CityResponse | null) {
  const cf = trusted ? headers.get("cf-ipcountry")?.toUpperCase() : "";
  const dbCode = record?.country?.iso_code;
  const code = cf && /^[A-Z]{2}$/.test(cf) && cf !== "XX" && regions.of(cf) ? cf : dbCode;
  const country = code && /^[A-Z]{2}$/.test(code) ? regions.of(code) : "";
  let cfCity = "";
  if (trusted) {
    try {
      cfCity = placeName(decodeURIComponent(headers.get("cf-ipcity") ?? ""));
    } catch { /* malformed header */ }
  }
  let city = cfCity;
  const compatible = !city && (!code || code === dbCode);
  const dbCity = placeName(record?.city?.names?.en);
  const region = compatible ? placeName(record?.subdivisions?.[0]?.names?.en) : "";
  if (compatible) city = dbCity;
  const place = [...new Set([city, region, country].filter(Boolean))].join(", ");
  const granularity: VisitGranularity | undefined =
    city ? "city" : region ? "region" : country ? "country" : undefined;
  const lat = record?.location?.latitude;
  const lon = record?.location?.longitude;
  const dbCountryMatches = !code || dbCode === code;
  const cityMatches = !cfCity || cfCity.toLocaleLowerCase() === dbCity.toLocaleLowerCase();
  const map = granularity && dbCountryMatches && cityMatches
    && typeof lat === "number" && typeof lon === "number"
    && Number.isFinite(lat) && Number.isFinite(lon)
    && Math.abs(lat) <= 90 && Math.abs(lon) <= 180
    ? { latitude: lat, longitude: lon, zoom: zoomForGranularity(granularity) }
    : undefined;
  return { place, granularity, map };
}

/** Sliding-window limiter: bounds Resend attempts per process (10/min, 60/h). */
function createLimiter(now: () => number, perMinute = 10, perHour = 60) {
  const attempts: number[] = [];
  return () => {
    const time = now();
    while (attempts.length && attempts[0]! <= time - 3_600_000) attempts.shift();
    if (attempts.length >= perHour || attempts.filter(t => t > time - 60_000).length >= perMinute) {
      return false;
    }
    attempts.push(time);
    return true;
  };
}

/** Constant-time comparison for secrets of equal length. */
function sameSecret(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function configuredVisitHandler() {
  const origins = process.env.VISIT_ORIGINS ?? "";
  return createVisitHandler(origins, process.env.VISIT_TRUST_CLOUDFLARE === "true",
    sendNotificationEmail, Date.now, origins.trim() ? createGeoLookup(process.env) : undefined,
    Number(process.env.VISIT_TRUSTED_PROXY_HOPS ?? 0), getVisitTracker());
}

export function createVisitHandler(
  origins: string,
  trustCloudflare: boolean,
  send = sendNotificationEmail,
  now = Date.now,
  lookup?: (ip: string) => CityResponse | null | undefined,
  proxyHops = 0,
  tracker?: VisitTracker,
) {
  const allowed = new Set(origins.split(",").map(value => value.trim()).filter(Boolean));
  const withinLimits = createLimiter(now);
  return async (request: Request, server?: { requestIP(req: Request): { address: string } | null }) => {
    const origin = request.headers.get("Origin") ?? "";
    if (!allowed.has(origin) || !/^https?:\/\//.test(origin) || !URL.canParse(origin)
        || new URL(origin).origin !== origin) {
      return new Response(null, { status: 403 });
    }
    const respond = (status: number) => new Response(null, {
      status,
      headers: { "Access-Control-Allow-Origin": origin, Vary: "Origin" },
    });

    // Origin can be forged outside browsers. Bound total Resend attempts per process.
    const time = now();
    if (!withinLimits()) {
      return respond(429);
    }

    const ip = visitorIp(request.headers, server?.requestIP(request)?.address, trustCloudflare, proxyHops);
    let record;
    try {
      if (ip) record = lookup?.(ip);
    } catch {
      console.warn("[visits] Local city lookup failed");
    }
    const geo = location(request.headers, trustCloudflare, record);
    const details = await visitDetails(request);
    const host = new URL(origin).host;
    const visit = tracker && ip
      ? tracker.record({ site: host, visitor: tracker.hash(ip), at: time })
      : undefined;
    const result = await send(buildVisitEmail({
      origin, place: geo.place, time, details,
      visitNumber: visit?.visitNumber,
      previousVisits: visit?.previousVisits,
      granularity: geo.granularity,
      map: geo.map,
    }));
    if (!result.ok) {
      console.warn("[visits] Resend delivery failed for", host);
      return respond(502);
    }
    return respond(204);
  };
}

const MAX_INGEST_BYTES = 8_192;

interface IngestPayload {
  event?: string;
  site?: string;
  path?: string;
  referrer?: string | null;
  visitor?: {
    country?: string | null;
    region?: string | null;
    city?: string | null;
    continent?: string | null;
    timezone?: string | null;
    latitude?: number | null;
    longitude?: number | null;
    ip_hash?: string | null;
  };
  agent?: {
    ua?: string;
    browser?: string;
    browser_version?: string | null;
    os?: string;
    os_version?: string | null;
    device_type?: string;
  };
  edge?: { colo?: string | null };
  received_at?: string;
}

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function placeText(value: unknown): string {
  const name = text(value, 80);
  return /^[\p{L}\p{M} .’'()-]{1,80}$/u.test(name) ? name : "";
}

function countryLabel(code: unknown): string {
  const value = text(code, 2).toUpperCase();
  return /^[A-Z]{2}$/.test(value) && value !== "XX" ? regions.of(value) ?? "" : "";
}

/**
 * Authenticated ingest for the aira-visits Cloudflare Worker.
 * The Worker runs at Cloudflare's edge, so its visitor location payload is
 * trusted only after the shared secret check; browser clients can never call
 * this route with location data.
 */
export function createVisitIngestHandler(
  options: { origins: string; secret: string; tracker?: VisitTracker },
  send = sendNotificationEmail,
  now = Date.now,
) {
  const allowed = new Set(options.origins.split(",").map(value => value.trim()).filter(Boolean));
  const withinLimits = createLimiter(now, 20, 120);
  return async (request: Request) => {
    if (!options.secret) return new Response(null, { status: 503 });
    const bearer = /^Bearer\s+(.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1]?.trim();
    if (!bearer || !sameSecret(bearer, options.secret)) {
      return new Response(null, { status: 401 });
    }
    const raw = await request.text();
    if (raw.length > MAX_INGEST_BYTES) return new Response(null, { status: 413 });
    let payload: IngestPayload;
    try {
      payload = JSON.parse(raw) as IngestPayload;
    } catch {
      return new Response(null, { status: 400 });
    }
    if (!payload || typeof payload !== "object") return new Response(null, { status: 400 });

    const site = text(payload.site, 200);
    if (!allowed.has(site) || !/^https?:/.test(site) || !URL.canParse(site) || new URL(site).origin !== site) {
      return new Response(null, { status: 403 });
    }
    if (!withinLimits()) return new Response(null, { status: 429 });

    const visitor = payload.visitor ?? {};
    const agent = payload.agent ?? {};
    const host = new URL(site).host;
    const cityName = placeText(visitor.city);
    const regionName = placeText(visitor.region);
    const countryName = countryLabel(visitor.country);
    const place = [cityName, regionName, countryName].filter(Boolean).join(", ");
    const granularity: VisitGranularity | undefined =
      cityName ? "city" : regionName ? "region" : countryName ? "country" : undefined;
    const timezone =
      typeof visitor.timezone === "string" && /^[A-Za-z0-9_+\-/]{1,64}$/.test(visitor.timezone)
        ? visitor.timezone
        : "";
    const lat =
      typeof visitor.latitude === "number" && Number.isFinite(visitor.latitude)
        && Math.abs(visitor.latitude) <= 90
        ? visitor.latitude
        : null;
    const lon =
      typeof visitor.longitude === "number" && Number.isFinite(visitor.longitude)
        && Math.abs(visitor.longitude) <= 180
        ? visitor.longitude
        : null;
    const coords = lat !== null && lon !== null ? `${lat.toFixed(2)}, ${lon.toFixed(2)}` : "";
    const device = [
      [text(agent.browser, 40), text(agent.browser_version, 20)].filter(Boolean).join(" "),
      [text(agent.os, 40), text(agent.os_version, 20)].filter(Boolean).join(" "),
    ].filter(Boolean).join(" on ");
    const deviceLine = [device, text(agent.device_type, 16)].filter(Boolean).join(" · ");

    const map = granularity && lat !== null && lon !== null
      ? { latitude: lat, longitude: lon, zoom: zoomForGranularity(granularity) }
      : undefined;
    const colo = text(payload.edge?.colo, 8);
    const at = now();
    const ipHash = text(visitor.ip_hash, 128);
    const visit = options.tracker && ipHash
      ? options.tracker.record({ site: host, visitor: "worker:" + ipHash, at })
      : undefined;
    const result = await send(buildVisitEmail({
      origin: site, place, time: at, coords, timezone,
      visitNumber: visit?.visitNumber,
      previousVisits: visit?.previousVisits,
      granularity, map,
      details: [
        ["Page", text(payload.path, 512) || "/"],
        ["Referrer", text(payload.referrer, 512) || "direct"],
        ["Device", deviceLine],
        ["Edge", colo ? `Cloudflare ${colo}` : ""],
      ],
    }));
    if (!result.ok) {
      console.warn("[visits] Resend delivery failed for", host);
      return new Response(null, { status: 502 });
    }
    return new Response(null, { status: 204 });
  };
}
