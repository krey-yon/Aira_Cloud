import Bowser from "bowser";

function display(value: unknown, pattern: RegExp) {
  return typeof value === "string" && pattern.test(value) ? value : "";
}

export async function visitDetails(request: Request) {
  const lines: string[] = [];
  const ua = request.headers.get("user-agent");
  if (ua && ua.length <= 1024) {
    const { browser, os, platform } = Bowser.parse(ua);
    const names = [platform.type, os.name, browser.name].filter(name =>
      display(name, /^[\w .()+-]{1,48}$/));
    if (names.length) lines.push(names.join(" · "));
  }
  if (!request.body) return lines;
  const reader = request.body.getReader();
  const buffer = new Uint8Array(2048);
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > buffer.length) {
        await reader.cancel();
        return lines;
      }
      buffer.set(value, size);
      size += value.length;
    }
    if (!size) return lines;
    const data = JSON.parse(new TextDecoder().decode(buffer.subarray(0, size)));
    if (!data || typeof data !== "object") return lines;
    const path = display(data.path, /^\/(?!\/)[^?#\s\\\p{C}]{0,255}$/u);
    const host = display(data.referrer, /^[a-z0-9.-]{1,253}$/i);
    const lang = display(data.language, /^[a-z]{2,8}(?:-[a-z0-9]{1,8}){0,4}$/i);
    const zone = display(data.timezone, /^[a-zA-Z_+\d/-]{1,64}$/);
    if (path) lines.push("Page: " + path);
    if (host) lines.push("Referred by: " + host);
    if (lang) lines.push("Language: " + lang);
    if (zone) lines.push("Time zone: " + zone);
    if ([data.width, data.height].every(n => Number.isInteger(n) && n > 0 && n <= 32768)) {
      lines.push("Screen: " + data.width + " × " + data.height);
    }
  } catch {
    // Optional metadata must never prevent a visit alert.
  }
  return lines;
}
