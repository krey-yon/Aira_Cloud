import { sendWatcherEmail } from "../watchers/resend.mail";

const regions = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });

function location(headers: Headers) {
  const code = headers.get("cf-ipcountry")?.toUpperCase() ?? "";
  const country = /^[A-Z]{2}$/.test(code) && code !== "XX" ? regions.of(code) : undefined;
  let city = headers.get("cf-ipcity") ?? "";
  try {
    city = decodeURIComponent(city);
  } catch {
    city = "";
  }
  if (!/^[\p{L}\p{M} .’'()-]{1,80}$/u.test(city)) city = "";
  return [city.trim(), country].filter(Boolean).join(", ");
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

export function createVisitHandler(
  origins: string,
  trustCloudflare: boolean,
  send = sendWatcherEmail,
  now = Date.now,
) {
  const allowed = new Set(origins.split(",").map(value => value.trim()).filter(Boolean));
  const withinLimits = createLimiter(now);
  return async (request: Request) => {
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

    const place = trustCloudflare ? location(request.headers) : "";
    const host = new URL(origin).host;
    const title = place ? `Someone from ${place} visited ${host}` : `Someone visited ${host}`;
    const result = await send({
      title,
      subject: title,
      body: place ? `Approximate location: ${place}` : "Visitor location unavailable.",
      observed: new Date(time).toLocaleString("en-IN", {
        timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "long",
      }),
      resourceUrl: origin,
    });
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

function placeName(value: unknown): string {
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
  options: { origins: string; secret: string },
  send = sendWatcherEmail,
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
    if (!allowed.has(site) || !URL.canParse(site) || new URL(site).origin !== site) {
      return new Response(null, { status: 403 });
    }
    if (!withinLimits()) return new Response(null, { status: 429 });

    const visitor = payload.visitor ?? {};
    const agent = payload.agent ?? {};
    const host = new URL(site).host;
    const place = [placeName(visitor.city), placeName(visitor.region), countryLabel(visitor.country)]
      .filter(Boolean)
      .join(", ");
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

    const title = place ? `Someone from ${place} visited ${host}` : `Someone visited ${host}`;
    const lines = [
      `Page: ${text(payload.path, 512) || "/"}`,
      `Referrer: ${text(payload.referrer, 512) || "direct"}`,
      deviceLine ? `Device: ${deviceLine}` : "",
      `Approximate location: ${place || "unavailable"}${coords ? ` (${coords})` : ""}${
        timezone ? ` · ${timezone}` : ""
      }`,
      text(payload.edge?.colo, 8) ? `Edge: Cloudflare ${text(payload.edge?.colo, 8)}` : "",
    ].filter(Boolean);

    const result = await send({
      title,
      subject: title,
      body: lines.join("\n"),
      observed: new Date(now()).toLocaleString("en-IN", {
        timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "long",
      }),
      resourceUrl: site,
    });
    if (!result.ok) {
      console.warn("[visits] Resend delivery failed for", host);
      return new Response(null, { status: 502 });
    }
    return new Response(null, { status: 204 });
  };
}
