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

export function buildVisitEmail({
  origin, place, time, coords = "", timezone = "", details = [],
}: {
  origin: string;
  place: string;
  time: number;
  coords?: string;
  timezone?: string;
  details?: [string, string][];
}) {
  const site = new URL(origin);
  if (!["https:", "http:"].includes(site.protocol) || site.origin !== origin) {
    throw new Error("Invalid visit origin");
  }
  const subject = place ? `Someone from ${place} visited ${site.host}` : `Someone visited ${site.host}`;
  const when = `${date.format(time)} · ${clock.format(time)} IST`;
  const location = place || "Unavailable";
  const extra = [coords, timezone].filter(Boolean).join(" · ");
  const rows = details.filter(([, value]) => value);
  const text = [
    subject, "",
    `Approximate location: ${location}${coords ? ` (${coords})` : ""}${timezone ? ` · ${timezone}` : ""}`,
    `Visit time: ${when}`,
    ...rows.map(([label, value]) => `${label}: ${value}`),
    "", `Open website: ${origin}`,
  ].join("\n");
  const context = rows.map(([label, value]) => `
    <tr>
      <td valign="top" width="82" style="padding:7px 0;color:#537069;font-size:14px">${escapeHtml(label)}</td>
      <td style="padding:7px 0;color:#142d27;font-size:14px;line-height:1.4;word-break:break-word;overflow-wrap:anywhere">${escapeHtml(value)}</td>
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
      h1 { font-size:34px !important; }
    }
  </style>
</head>
<body style="margin:0;background:#eff3f0;font-family:Arial,Helvetica,sans-serif;color:#142d27">
  <div style="display:none;max-height:0;overflow:hidden;mso-hide:all">Visit recorded on ${when}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#eff3f0">
    <tr><td align="center" style="padding:32px 12px">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#ffffff"
        style="max-width:540px;border-radius:20px;text-align:left">
        <tr><td class="pad" bgcolor="#103b33" style="border-radius:20px 20px 0 0;padding:26px 36px 34px;color:#ffffff">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
            <tr>
              <td style="color:#ffffff;font-size:22px;font-weight:bold;letter-spacing:-1px"><span style="color:#c6f990">✳</span> Aira</td>
              <td align="right" style="color:#c6f990;font-size:11px;font-weight:bold;letter-spacing:1.6px">NEW VISIT</td>
            </tr>
          </table>
          <h1 style="margin:36px 0 0;font-size:44px;line-height:1.15;letter-spacing:-1.5px;color:#ffffff;word-break:break-word;overflow-wrap:anywhere">${escapeHtml(site.host)}</h1>
        </td></tr>
        <tr><td class="pad" style="padding:30px 36px 34px">
          <p style="margin:0 0 7px;color:#537069;font-size:14px">Approximate location</p>
          <p style="margin:0;color:#142d27;font-size:23px;line-height:1.3;font-weight:bold;overflow-wrap:anywhere">${escapeHtml(location)}</p>
          ${extra ? `<p style="margin:7px 0 0;color:#537069;font-size:13px;line-height:1.5;overflow-wrap:anywhere">${escapeHtml(extra)}</p>` : ""}
          <p style="margin:21px 0 7px;border-top:1px solid #dfe8e4;padding-top:21px;color:#537069;font-size:14px">Visit time</p>
          <p style="margin:0 0 28px;color:#142d27;font-size:17px;line-height:1.5;font-weight:bold">${when}</p>
          ${context ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="table-layout:fixed;margin:0 0 22px">${context}</table>` : ""}
          <a href="${escapeHtml(origin)}" style="display:block;background:#c6f990;border:14px solid #c6f990;border-radius:10px;color:#103b33;text-align:center;text-decoration:none;font-size:16px;font-weight:bold">Open website &nbsp;↗</a>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
  return { subject, html, text };
}
