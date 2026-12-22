import type { CityResponse } from "maxmind";
import { createGeoLookup, visitorIp } from "./geo";
import { visitDetails } from "./details";
import { sendWatcherEmail } from "../watchers/resend.mail";

const regions = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });

function placeName(value?: string) {
  return value && /^[\p{L}\p{M} .’'()-]{1,80}$/u.test(value) ? value.trim() : "";
}

function location(headers: Headers, trusted: boolean, record?: CityResponse | null) {
  const cf = trusted ? headers.get("cf-ipcountry")?.toUpperCase() : "";
  const dbCode = record?.country?.iso_code;
  const code = cf && /^[A-Z]{2}$/.test(cf) && cf !== "XX" && regions.of(cf) ? cf : dbCode;
  const country = code && /^[A-Z]{2}$/.test(code) ? regions.of(code) : "";
  let city = "";
  if (trusted) {
    try {
      city = placeName(decodeURIComponent(headers.get("cf-ipcity") ?? ""));
    } catch { /* malformed header */ }
  }
  const compatible = !city && (!code || code === dbCode);
  const region = compatible ? placeName(record?.subdivisions?.[0]?.names?.en) : "";
  if (compatible) city = placeName(record?.city?.names?.en);
  return [...new Set([city, region, country].filter(Boolean))].join(", ");
}

export function configuredVisitHandler() {
  const origins = process.env.VISIT_ORIGINS ?? "";
  return createVisitHandler(origins, process.env.VISIT_TRUST_CLOUDFLARE === "true",
    sendWatcherEmail, Date.now, origins.trim() ? createGeoLookup(process.env) : undefined,
    Number(process.env.VISIT_TRUSTED_PROXY_HOPS ?? 0));
}

export function createVisitHandler(
  origins: string,
  trustCloudflare: boolean,
  send = sendWatcherEmail,
  now = Date.now,
  lookup?: (ip: string) => CityResponse | null | undefined,
  proxyHops = 0,
) {
  const allowed = new Set(origins.split(",").map(value => value.trim()).filter(Boolean));
  const attempts: number[] = [];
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
    while (attempts.length && attempts[0]! <= time - 3_600_000) attempts.shift();
    if (attempts.length >= 60 || attempts.filter(t => t > time - 60_000).length >= 10) {
      return respond(429);
    }
    attempts.push(time);

    const ip = visitorIp(request.headers, server?.requestIP(request)?.address, trustCloudflare, proxyHops);
    let record;
    try {
      if (ip) record = lookup?.(ip);
    } catch {
      console.warn("[visits] Local city lookup failed");
    }
    const place = location(request.headers, trustCloudflare, record);
    const details = await visitDetails(request);
    if (place) details.unshift("Approximate location: " + place);
    const host = new URL(origin).host;
    const title = place ? `Someone from ${place} visited ${host}` : `Someone visited ${host}`;
    const result = await send({
      title,
      subject: title,
      body: details.join("\n") || "Visitor location unavailable.",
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
