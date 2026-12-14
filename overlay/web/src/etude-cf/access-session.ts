// etude-cloudflare: Cloudflare Access in front of a self-hosted Sync server, for the notice in sync-signin-banner.tsx.
// The app itself comes from the service worker's cache, so it opens even after the Access session expired. Sync then
// fails: Access answers each /v1 request with a redirect to its login page, fetch hits a CORS error, and the sync client
// treats that as offline and shows nothing. This asks Access directly: GET /v1/server on the app's own origin with
// redirect "manual" and X-Requested-With, so an expired session comes back as an opaque redirect or a 401 (that route is
// public on the worker and answers 200 when Access lets the request through).
// No imports, so test/etude-cf-access-session.test.ts can run it without the app's dependencies.

export type AccessVerdict = "ok" | "expired" | "unknown";

/** Where a click on the notice goes: the site root, outside the service worker's scope, so the navigation reaches
 * Cloudflare Access, which shows its login and then sends the browser back here (the worker forwards / to the app). */
export const ACCESS_LOGIN_PATH = "/";

export function accessVerdict(res: { type?: string; status: number }): AccessVerdict {
  if (res.type === "opaqueredirect") return "expired";
  if (res.status === 401) return "expired";
  if (res.status >= 200 && res.status < 300) return "ok";
  return "unknown";
}

/** Only for Sync on this same origin (the self-hosted setup); any other server is left alone. */
export function syncOnThisOrigin(status: { configured?: boolean; kind?: string | null; server?: string | null } | null | undefined, origin: string): boolean {
  if (!status?.configured || status.kind !== "cloud" || !status.server) return false;
  try {
    return new URL(status.server).origin === origin;
  } catch {
    return false;
  }
}

/** "unknown" when the request didn't get an answer at all (really offline) or got one that says nothing about Access. */
export async function probeAccess(origin: string, doFetch: typeof fetch = fetch): Promise<AccessVerdict> {
  try {
    const res = await doFetch(`${origin}/v1/server`, {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "manual",
      headers: { "X-Requested-With": "XMLHttpRequest" },
    });
    return accessVerdict(res);
  } catch {
    return "unknown";
  }
}
