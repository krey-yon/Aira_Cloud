import Bowser from "bowser";

function display(value: unknown, pattern: RegExp) {
  return typeof value === "string" && pattern.test(value) ? value : "";
}

function deviceKind(type?: string, osName?: string) {
  if (type === "mobile") return "Mobile";
  if (type === "tablet") return "Tablet";
  if (type === "tv") return "TV";
  if (type === "console") return "Console";
  if (type === "desktop") {
    if (/mac/i.test(osName ?? "")) return "MacBook";
    if (/chrome ?os/i.test(osName ?? "")) return "Chromebook";
    return "Laptop / desktop";
  }
  return "";
}

export async function visitDetails(request: Request): Promise<[string, string][]> {
  const rows: [string, string][] = [];
  const ua = request.headers.get("user-agent");
  if (ua && ua.length <= 1024) {
    const { browser, os, platform } = Bowser.parse(ua);
    const kind = deviceKind(platform.type, os.name);
    const names = [kind, os.name, browser.name].filter(name =>
      display(name, /^[\w ./()+-]{1,48}$/));
    if (names.length) rows.push(["Device", names.join(" · ")]);
  }
  if (!request.body) return rows;
  const reader = request.body.getReader();
  const buffer = new Uint8Array(2048);
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > buffer.length) {
        await reader.cancel();
        return rows;
      }
      buffer.set(value, size);
      size += value.length;
    }
    if (!size) return rows;
    const data = JSON.parse(new TextDecoder().decode(buffer.subarray(0, size)));
    if (!data || typeof data !== "object") return rows;
    const path = display(data.path, /^\/(?!\/)[^?#\s\\\p{C}]{0,255}$/u);
    const host = display(data.referrer, /^[a-z0-9.-]{1,253}$/i);
    const lang = display(data.language, /^[a-z]{2,8}(?:-[a-z0-9]{1,8}){0,4}$/i);
    const zone = display(data.timezone, /^[a-zA-Z_+\d/-]{1,64}$/);
    if (path) rows.push(["Page", path]);
    if (host) rows.push(["Referrer", host]);
    if (lang) rows.push(["Language", lang]);
    if (zone) rows.push(["Time zone", zone]);
  } catch {
    // Optional metadata must never prevent a visit alert.
  }
  return rows;
}
