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

export function createVisitHandler(
  origins: string,
  trustCloudflare: boolean,
  send = sendWatcherEmail,
  now = Date.now,
) {
  const allowed = new Set(origins.split(",").map(value => value.trim()).filter(Boolean));
  const attempts: number[] = [];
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
    while (attempts.length && attempts[0]! <= time - 3_600_000) attempts.shift();
    if (attempts.length >= 60 || attempts.filter(t => t > time - 60_000).length >= 10) {
      return respond(429);
    }
    attempts.push(time);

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
