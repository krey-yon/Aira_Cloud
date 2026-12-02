/** How many pages are needed to show `total` rows at `pageSize`. */
export function pageCount(total: number, pageSize: number): number {
  if (!Number.isFinite(total) || !Number.isFinite(pageSize) || pageSize <= 0 || total <= 0) {
    return 0;
  }
  return Math.floor(total / pageSize);
}
