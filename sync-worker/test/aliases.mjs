// Account aliases (ACCESS_ALIASES): a listed alias signs in to its owner's account; nobody else does.
// Run against the Access test worker started with
//   ACCESS_ALIASES="work@x.test=home@x.test,*@wild.test=home@x.test,@dom.test=home@x.test,dom.test=home@x.test,loose@x.test"
// Usage: node test/aliases.mjs <worker-url> <fake-access-url>
import assert from "node:assert/strict";
const [S, A] = process.argv.slice(2);
const ADMIN = process.env.ADMIN || "local-admin";
const jwtFor = async (email) => (await (await fetch(A + "/sign", { method: "POST", body: JSON.stringify({ email }) })).json()).jwt;
const call = async (method, path, { jwt, token, body } = {}) => {
  const h = {};
  if (jwt) h["cf-access-jwt-assertion"] = jwt;
  if (token) h.authorization = `Bearer ${token}`;
  if (body !== undefined) h["content-type"] = "application/json";
  const r = await fetch(S + path, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: r.status, data: r.headers.get("content-type")?.includes("json") ? await r.json() : null };
};
const signInAs = async (email) => {
  const jwt = await jwtFor(email);
  const a = await call("GET", "/v1/auth/access", { jwt });
  assert.equal(a.status, 200, "access token for " + email);
  const v = await call("POST", "/v1/auth/email/verify", { jwt, body: { token: a.data.token, deviceName: "t" } });
  assert.equal(v.status, 200, "verify for " + email);
  return { jwt, token: v.data.token, accessEmail: a.data.email, account: v.data.account };
};
const events = async (s) => (await call("GET", "/v1/sync/events?after=0", { jwt: s.jwt, token: s.token })).data.events.map((e) => e.id);

// The owner's own account, with one event in it.
const home = await signInAs("home@x.test");
assert.equal(home.account.email, "home@x.test");
assert.equal((await call("POST", "/v1/sync/events", { jwt: home.jwt, token: home.token, body: { events: [{ id: "h1", ciphertext: "home-data" }] } })).status, 200);

// The alias lands in the same account: same id, same events, same vault.
const work = await signInAs("work@x.test");
assert.equal(work.accessEmail, "home@x.test", "access token is issued for the owner");
assert.equal(work.account.id, home.account.id, "alias opens the owner's account");
assert.equal((await call("GET", "/v1/me", { jwt: work.jwt, token: work.token })).data.email, "home@x.test");
assert.deepEqual(await events(work), ["h1"], "alias sees the owner's events");
assert.equal((await call("POST", "/v1/sync/events", { jwt: work.jwt, token: work.token, body: { events: [{ id: "w1", ciphertext: "from-work" }] } })).status, 200);
assert.deepEqual(await events(home), ["h1", "w1"], "owner sees what the alias wrote");
const vh = await call("GET", "/v1/vault", { jwt: home.jwt, token: home.token });
const vw = await call("GET", "/v1/vault", { jwt: work.jwt, token: work.token });
assert.deepEqual(vw.data, vh.data, "same vault");
// Case and spaces in the Access email do not matter.
const workCase = await signInAs("  Work@X.Test ");
assert.equal(workCase.account.id, home.account.id, "alias match ignores case");
// Either identity may use either device token: both resolve to the same person.
assert.equal((await call("GET", "/v1/me", { jwt: home.jwt, token: work.token })).status, 200, "owner identity + alias device");
assert.equal((await call("GET", "/v1/me", { jwt: work.jwt, token: home.token })).status, 200, "alias identity + owner device");
// An admin magic link for the alias also opens the owner's account.
const ml = await (await fetch(S + "/admin/link", { method: "POST", headers: { authorization: `Bearer ${ADMIN}`, "content-type": "application/json" }, body: JSON.stringify({ email: "work@x.test", ttlHours: 1 }) })).json();
const mv = await call("POST", "/v1/auth/email/verify", { body: { token: ml.url.split("#link=")[1] } });
assert.equal(mv.data.account.id, home.account.id, "magic link for alias opens owner's account");

// Negative: a third address is not let in to the owner's account, by any route.
const third = await signInAs("third@x.test");
assert.notEqual(third.account.id, home.account.id, "third address gets its own account");
assert.equal(third.account.email, "third@x.test");
assert.deepEqual(await events(third), [], "third address sees none of the owner's events");
assert.equal((await call("GET", "/v1/sync/events?after=0", { jwt: third.jwt, token: home.token })).status, 403, "third identity + owner device");
assert.equal((await call("GET", "/v1/sync/events?after=0", { jwt: third.jwt, token: work.token })).status, 403, "third identity + alias device");
assert.equal((await call("GET", "/v1/sync/events?after=0", { jwt: home.jwt, token: third.token })).status, 403, "owner identity + third device");
// Negative: wildcard, domain and malformed entries are ignored.
for (const e of ["anyone@wild.test", "x@dom.test", "loose@x.test", "work@x.test.evil", "evil-work@x.test"]) {
  const s = await signInAs(e);
  assert.notEqual(s.account.id, home.account.id, `${e} must not open the owner's account`);
  assert.equal(s.account.email, e, `${e} keeps its own account`);
}
// The alias never gets an account of its own.
const stats = await (await fetch(S + "/admin/stats", { headers: { authorization: `Bearer ${ADMIN}` } })).json();
assert.ok(!stats.accounts.some((a) => a.email === "work@x.test"), "no account created for the alias");

// Blocking the owner also blocks the alias.
await fetch(S + "/admin/block", { method: "POST", headers: { authorization: `Bearer ${ADMIN}`, "content-type": "application/json" }, body: JSON.stringify({ email: "home@x.test" }) });
assert.equal((await call("GET", "/v1/auth/access", { jwt: work.jwt })).status, 403, "blocked owner: alias cannot sign in");
await fetch(S + "/admin/block", { method: "POST", headers: { authorization: `Bearer ${ADMIN}`, "content-type": "application/json" }, body: JSON.stringify({ email: "home@x.test", blocked: false }) });
console.log("aliases: all checks passed");
