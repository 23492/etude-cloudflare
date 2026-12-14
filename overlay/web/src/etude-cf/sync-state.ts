// etude-cloudflare: whether an automatic sync is running, for the card load log (card-start.tsx). sync.ts wraps its
// /api/sync/auto request in trackSync (patches/0002-card-frame-start-watchdog.patch).

let syncs = 0;
/** Whether an automatic sync is running now. */
export const syncing = () => syncs > 0;
/** Counts `request` as a running automatic sync until it settles. */
export function trackSync<T>(request: Promise<T>): Promise<T> {
  syncs++;
  return request.finally(() => {
    syncs--;
  });
}
