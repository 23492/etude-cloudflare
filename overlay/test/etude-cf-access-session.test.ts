// etude-cloudflare (overlay/web/src/etude-cf/access-session.ts): how the app tells an expired Cloudflare Access session from being offline.
import { test } from "node:test";
import assert from "node:assert/strict";
import { accessVerdict, probeAccess, syncOnThisOrigin, ACCESS_LOGIN_PATH } from "../web/src/etude-cf/access-session.ts";

test("an opaque redirect or a 401 from /v1/server means the Access session expired", () => {
  assert.equal(accessVerdict({ type: "opaqueredirect", status: 0 }), "expired");
  assert.equal(accessVerdict({ type: "basic", status: 401 }), "expired");
  assert.equal(accessVerdict({ type: "basic", status: 200 }), "ok");
  assert.equal(accessVerdict({ type: "basic", status: 404 }), "unknown");
  assert.equal(accessVerdict({ type: "basic", status: 503 }), "unknown");
});

test("the probe asks without following redirects and with X-Requested-With, and a network error is not 'expired'", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fake = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return { type: "opaqueredirect", status: 0 } as Response;
  }) as unknown as typeof fetch;
  assert.equal(await probeAccess("https://etude.example.com", fake), "expired");
  assert.equal(calls[0].url, "https://etude.example.com/v1/server");
  assert.equal(calls[0].init.redirect, "manual");
  assert.equal(calls[0].init.credentials, "same-origin");
  assert.equal((calls[0].init.headers as Record<string, string>)["X-Requested-With"], "XMLHttpRequest");
  const offline = (async () => { throw new TypeError("Failed to fetch"); }) as unknown as typeof fetch;
  assert.equal(await probeAccess("https://etude.example.com", offline), "unknown");
});

test("only Sync on this same origin is probed", () => {
  const o = "https://etude.example.com";
  assert.equal(syncOnThisOrigin({ configured: true, kind: "cloud", server: "https://etude.example.com" }, o), true);
  assert.equal(syncOnThisOrigin({ configured: true, kind: "cloud", server: "https://etude.example.com/" }, o), true);
  assert.equal(syncOnThisOrigin({ configured: true, kind: "cloud", server: "https://sync.etude.study" }, o), false);
  assert.equal(syncOnThisOrigin({ configured: true, kind: "folder", server: null }, o), false);
  assert.equal(syncOnThisOrigin({ configured: false, kind: "cloud", server: o }, o), false);
  assert.equal(syncOnThisOrigin(null, o), false);
  assert.equal(syncOnThisOrigin({ configured: true, kind: "cloud", server: "not a url" }, o), false);
});

test("the sign-in link is the site root, outside the service worker's /app/ scope", () => {
  assert.equal(ACCESS_LOGIN_PATH, "/");
});
