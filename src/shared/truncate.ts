/** Keep both ends of a long label, e.g. a canvas id in a tight console cell. */
export function truncateMiddle(text: string, max: number, ellipsis = "…"): string {
  if (!Number.isFinite(max) || max < 1) return "";
  const limit = Math.floor(max);
  if (text.length <= limit) return text;
  if (limit <= ellipsis.length) return ellipsis.slice(0, limit);

  const keep = limit - ellipsis.length;
  const head = Math.ceil(keep / 2);
  const tail = keep - head;
  return `${text.slice(0, head)}${ellipsis}${text.slice(text.length - tail)}`;
}
