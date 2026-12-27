function escapeHtml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

const date = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric",
});
const clock = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit",
});

function stamp(time: number) {
  return `${date.format(time)} · ${clock.format(time)} IST`;
}

export function ordinal(value: number) {
  const mod100 = value % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${value}th`;
  return value + ({ 1: "st", 2: "nd", 3: "rd" }[value % 10] ?? "th");
}

function elapsed(earlier: number, later: number) {
  const seconds = Math.max(0, Math.round((later - earlier) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.round(days / 30);
  if (months < 12) return `${months}mo ago`;
  return `${Math.round(months / 12)}y ago`;
}

export type VisitGranularity = "city" | "region" | "country";

export function buildVisitEmail({
  origin, place, time, coords = "", timezone = "", details = [],
  visitNumber = 1, previousVisits = [], granularity, map,
}: {
  origin: string;
  place: string;
  time: number;
  coords?: string;
  timezone?: string;
  details?: [string, string][];
  visitNumber?: number;
  previousVisits?: number[];
  granularity?: VisitGranularity;
  map?: { latitude: number; longitude: number; zoom: number };
}) {
  const site = new URL(origin);
  if (!["https:", "http:"].includes(site.protocol) || site.origin !== origin) {
    throw new Error("Invalid visit origin");
  }
  const visit = Number.isFinite(visitNumber) && visitNumber >= 1 ? Math.floor(visitNumber) : 1;
  const returning = visit > 1;
  const nth = ordinal(visit);
  const from = place ? `Someone from ${place}` : "Someone";
  const subject = returning
    ? `${from} revisited ${site.host} for the ${nth} time`
    : `${from} visited ${site.host}`;
  const when = stamp(time);
  const location = place || "Unavailable";
  const extra = [coords, timezone].filter(Boolean).join(" · ");
  const rows = details.filter(([, value]) => value);
  const previous = previousVisits.filter(n => Number.isFinite(n)).sort((a, b) => b - a);
  const levelLabel = granularity === "city" ? "City-level match"
    : granularity === "region" ? "Region-level match"
    : granularity === "country" ? "Country-level match" : "";
  const mapValid = map && Number.isFinite(map.latitude) && Number.isFinite(map.longitude)
    && Number.isFinite(map.zoom)
    && Math.abs(map.latitude) <= 90 && Math.abs(map.longitude) <= 180;
  const lat = mapValid ? map.latitude.toFixed(4) : "";
  const lon = mapValid ? map.longitude.toFixed(4) : "";
  const mapUrl = mapValid
    ? `https://static-maps.yandex.ru/1.x/?lang=en_US&ll=${lon},${lat}&z=${map.zoom}&l=map&size=520x240&pt=${lon},${lat},pm2rdm`
    : "";
  const osmUrl = mapValid
    ? `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=${map.zoom}/${lat}/${lon}`
    : "";

  const text = [
    subject, "",
    `Approximate location: ${location}${coords ? ` (${coords})` : ""}${timezone ? ` · ${timezone}` : ""}`,
    `Visit time: ${when}`,
    returning
      ? `Visit number: ${nth} visit (returning visitor)`
      : "Visit number: first visit",
    ...(returning && previous.length ? [
      previous.length === 1 ? "Previous visit:" : "Previous visits:",
      ...previous.map(t => `- ${stamp(t)} (${elapsed(t, time)})`),
    ] : []),
    ...rows.map(([label, value]) => `${label}: ${value}`),
    ...(mapValid ? [`Map: ${osmUrl}${levelLabel ? ` (${levelLabel})` : ""}`] : []),
    "", `Open website: ${origin}`,
  ].join("\n");

  const previousItems = previous.map(t => `
                <tr>
                  <td valign="top" width="14" style="padding:4px 0;color:#5f9a6f;font-size:12px;line-height:1.5">•</td>
                  <td style="padding:4px 0;color:#142d27;font-size:13px;line-height:1.5">${escapeHtml(stamp(t))} <span style="color:#6c837b">(${escapeHtml(elapsed(t, time))})</span></td>
                </tr>`).join("");
  const previousPanel = returning ? `
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#f2f8ee"
              style="table-layout:fixed;margin:22px 0 0;border:1px solid #d9ebcd;border-radius:16px">
              <tr><td style="padding:16px 18px">
                <p style="margin:0 0 5px;color:#2f6b3a;font-size:11px;font-weight:bold;letter-spacing:1.2px;text-transform:uppercase">Returning visitor</p>
                <p style="margin:0;color:#142d27;font-size:17px;line-height:1.4;font-weight:bold">${nth} visit from this address</p>${previous.length ? `
                <p style="margin:12px 0 2px;color:#537069;font-size:11px;font-weight:bold;letter-spacing:1.1px;text-transform:uppercase">${previous.length === 1 ? "Previous visit" : "Previous visits"}</p>
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="table-layout:fixed">${previousItems}
                </table>` : ""}
              </td></tr>
            </table>` : "";

  const mapPanel = mapValid ? `
          <p style="margin:26px 0 6px;color:#537069;font-size:12px;font-weight:bold;letter-spacing:1.2px;text-transform:uppercase">Approximate area</p>
          <a href="${escapeHtml(osmUrl)}" style="display:block;text-decoration:none">
            <img src="${escapeHtml(mapUrl)}" width="488" alt="Map of the visitor's approximate area" style="display:block;width:100%;height:auto;border:0;border-radius:14px;background:#e6eee9">
          </a>
          <p style="margin:8px 0 0;color:#537069;font-size:12px;line-height:1.5">${escapeHtml(levelLabel)}${levelLabel ? " · " : ""}Centered on the most specific location available · <a href="${escapeHtml(osmUrl)}" style="color:#2f6b3a;text-decoration:underline">Open in OpenStreetMap</a></p>` : "";

  const context = rows.map(([label, value], index) => `
                <tr>
                  <td valign="top" width="104" style="padding:9px 0;${index ? "border-top:1px solid #edf3ef;" : ""}color:#537069;font-size:13px">${escapeHtml(label)}</td>
                  <td style="padding:9px 0;${index ? "border-top:1px solid #edf3ef;" : ""}color:#142d27;font-size:14px;line-height:1.45;word-break:break-word;overflow-wrap:anywhere">${escapeHtml(value)}</td>
                </tr>`).join("");

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(subject)}</title>
  <style>
    @media only screen and (max-width:480px) {
      .pad { padding-left:22px !important; padding-right:22px !important; }
      .host { font-size:32px !important; }
      .col { display:block !important; width:100% !important; border-left:0 !important; padding-left:0 !important; }
    }
  </style>
</head>
<body style="margin:0;background:#eff3f0;font-family:Arial,Helvetica,sans-serif;color:#142d27">
  <div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${escapeHtml(subject)} · ${when}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#eff3f0">
    <tr><td align="center" style="padding:32px 12px">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#ffffff"
        style="max-width:560px;border-radius:24px;text-align:left;overflow:hidden">
        <tr><td class="pad" bgcolor="#103b33" style="border-radius:24px 24px 0 0;padding:26px 36px 32px;color:#ffffff">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
            <tr>
              <td style="color:#ffffff;font-size:22px;font-weight:bold;letter-spacing:-1px"><span style="color:#c6f990">✳</span> Aira</td>
              <td align="right" valign="top"><span style="display:inline-block;background:${returning ? "#c6f990" : "#1e4f43"};color:${returning ? "#103b33" : "#c6f990"};border-radius:999px;padding:5px 11px;font-size:10px;font-weight:bold;letter-spacing:1.4px">${returning ? `REVISIT #${visit}` : "NEW VISIT"}</span></td>
            </tr>
          </table>
          <h1 class="host" style="margin:34px 0 0;font-size:42px;line-height:1.12;letter-spacing:-1.5px;color:#ffffff;word-break:break-word;overflow-wrap:anywhere">${escapeHtml(site.host)}</h1>
          <p style="margin:10px 0 0;color:#b8d8ce;font-size:13px">${returning ? `Returning visitor · ${nth} visit` : "First visit from this visitor"}</p>
        </td></tr>
        <tr><td class="pad" style="padding:30px 36px 34px">
          <p style="margin:0 0 6px;color:#537069;font-size:12px;font-weight:bold;letter-spacing:1.2px;text-transform:uppercase">Approximate location</p>
          <p style="margin:0;color:#142d27;font-size:24px;line-height:1.3;font-weight:bold;overflow-wrap:anywhere">${escapeHtml(location)}</p>
          ${extra ? `<p style="margin:7px 0 0;color:#537069;font-size:13px;line-height:1.5;overflow-wrap:anywhere">${escapeHtml(extra)}</p>` : ""}
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:22px 0 0;border-top:1px solid #e3ece7">
            <tr>
              <td class="col" valign="top" width="50%" style="padding:18px 14px 0 0">
                <p style="margin:0 0 5px;color:#537069;font-size:12px;font-weight:bold;letter-spacing:1.2px;text-transform:uppercase">Visit time</p>
                <p style="margin:0;color:#142d27;font-size:16px;line-height:1.45;font-weight:bold">${when}</p>
              </td>
              <td class="col" valign="top" width="50%" style="padding:18px 0 0 14px;border-left:1px solid #e3ece7">
                <p style="margin:0 0 5px;color:#537069;font-size:12px;font-weight:bold;letter-spacing:1.2px;text-transform:uppercase">Visit count</p>
                <p style="margin:0;color:#142d27;font-size:16px;line-height:1.45;font-weight:bold">${returning ? `${nth} visit` : "First visit"}</p>
              </td>
            </tr>
          </table>
          ${previousPanel}
          ${mapPanel}
          ${context ? `<p style="margin:26px 0 4px;color:#537069;font-size:12px;font-weight:bold;letter-spacing:1.2px;text-transform:uppercase">Visit details</p>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="table-layout:fixed;margin:0 0 24px">${context}
          </table>` : ""}
          <a href="${escapeHtml(origin)}" style="display:block;margin-top:${context ? "0" : "28px"};background:#c6f990;border:14px solid #c6f990;border-radius:12px;color:#103b33;text-align:center;text-decoration:none;font-size:16px;font-weight:bold">Open website &nbsp;↗</a>
        </td></tr>
      </table>
      <p style="margin:16px 8px 0;color:#6a8078;font-size:12px;line-height:1.5">Aira · visit alert${returning ? ` · revisit #${visit}` : ""}</p>
    </td></tr>
  </table>
</body>
</html>`;
  return { subject, html, text };
}
