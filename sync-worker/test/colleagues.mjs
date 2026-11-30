// Colleagues on one server: every new Access identity gets its own account, collection, vault and blobs at its
// first sign-in, and nobody reaches the owner's account (ACCESS_ALIASES) or another colleague's.
// Run against the Access test worker that aliases.mjs uses (ACCESS_ALIASES maps work@x.test to home@x.test).
// Usage: node test/colleagues.mjs <worker-url> <fake-access-url>
import assert from "node:assert/strict";
const [S, A] = process.argv.slice(2);
const ADMIN = process.env.ADMIN || "local-admin";
const run = Date.now().toString(36); // fresh addresses on every run, so a reused local D1 never hides a bug
const jwtFor = async (email) => (await (await fetch(A + "/sign", { method: "POST", body: JSON.stringify({ email }) })).json()).jwt;
const call = async (method, path, { jwt, token, body, raw } = {}) => {
  const h = {};
  if (jwt) h["cf-access-jwt-assertion"] = jwt;
  if (token) h.authorization = `Bearer ${token}`;
  if (body !== undefined && !raw) h["content-type"] = "application/json";
  const r = await fetch(S + path, { method, headers: h, body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined) });
  const ct = r.headers.get("content-type") || "";
  return { status: r.status, data: ct.includes("json") ? await r.json() : new Uint8Array(await r.arrayBuffer()) };
};
const signInAs = async (email) => {
  const jwt = await jwtFor(email);
  const a = await call("GET", "/v1/auth/access", { jwt });
  assert.equal(a.status, 200, "access token for " + email);
  const v = await call("POST", "/v1/auth/email/verify", { jwt, body: { token: a.data.token, deviceName: "t" } });
  assert.equal(v.status, 200, "verify for " + email + ": " + JSON.stringify(v.data));
  return { email, jwt, token: v.data.token, accessEmail: a.data.email, account: v.data.account };
};
const as = (s) => ({ jwt: s.jwt, token: s.token });
const eventIds = async (s) => (await call("GET", "/v1/sync/events?after=0", as(s))).data.events.map((e) => e.id);
const hash = (c) => c.repeat(64);

// The owner (Kiran's role) with data in every store: events, vault keys, a blob, a snapshot.
const home = await signInAs("home@x.test");
await call("POST", "/v1/sync/events", { ...as(home), body: { events: [{ id: `home-${run}`, ciphertext: "home-secret" }] } });
const homeKeys = await call("GET", "/v1/vault/keys", as(home));
if (homeKeys.status === 404) assert.equal((await call("PUT", "/v1/vault/server-key", { ...as(home), body: { vk: "home-vk" } })).status, 200);
assert.equal((await call("PUT", `/v1/blobs/${hash("a")}`, { ...as(home), raw: new TextEncoder().encode("home-blob") })).status, 201);

// Two colleagues on the same domain: each a new, empty account of their own.
const c1 = await signInAs(`colleague1.${run}@corp.test`);
const c2 = await signInAs(`colleague2.${run}@corp.test`);
for (const c of [c1, c2]) {
  assert.equal(c.accessEmail, c.email, "access token is issued for the colleague's own address");
  assert.equal(c.account.email, c.email, "account carries the colleague's own address");
  assert.notEqual(c.account.id, home.account.id, "colleague does not land in the owner's account");
  assert.deepEqual(await eventIds(c), [], "new colleague starts with no events");
  const v = await call("GET", "/v1/vault", as(c));
  assert.deepEqual([v.data.hasKeys, v.data.events, v.data.blobs, v.data.usedBytes], [false, 0, 0, 0], "new colleague starts with an empty vault");
  assert.equal((await call("GET", "/v1/vault/server-key", as(c))).status, 404, "no vault key of anyone else");
  assert.equal((await call("GET", "/v1/vault/snapshot", as(c))).status, 404, "no snapshot of anyone else");
  assert.equal((await call("GET", `/v1/blobs/${hash("a")}`, as(c))).status, 404, "owner's blob is not readable by name");
  assert.equal((await call("GET", "/v1/devices", as(c))).data.devices.length, 1, "only the colleague's own device");
}
assert.notEqual(c1.account.id, c2.account.id, "two colleagues get two accounts");

// Each colleague's data stays in their own account, also with the same event id and blob name as someone else.
await call("POST", "/v1/sync/events", { ...as(c1), body: { events: [{ id: `home-${run}`, ciphertext: "c1-data" }, { id: `c1-${run}`, ciphertext: "c1-more" }] } });
await call("PUT", `/v1/blobs/${hash("a")}`, { ...as(c1), raw: new TextEncoder().encode("c1-blob") });
assert.deepEqual(await eventIds(c2), [], "colleague 2 sees nothing of colleague 1");
assert.equal(new TextDecoder().decode((await call("GET", `/v1/blobs/${hash("a")}`, as(home))).data), "home-blob", "owner's blob untouched by a colleague's blob with the same name");
assert.equal(new TextDecoder().decode((await call("GET", `/v1/blobs/${hash("a")}`, as(c1))).data), "c1-blob");
assert.ok((await eventIds(home)).every((id) => !id.startsWith("c1-")), "owner sees nothing of colleague 1");
const homeEv = (await call("GET", "/v1/sync/events?after=0", as(home))).data.events.find((e) => e.id === `home-${run}`);
assert.equal(homeEv.ciphertext, "home-secret", "same event id in another account does not overwrite the owner's event");
// Deleting by name only touches the caller's own blob.
assert.equal((await call("DELETE", `/v1/blobs/${hash("a")}`, as(c2))).status, 404, "colleague 2 cannot delete a blob it does not have");
assert.equal((await call("GET", `/v1/blobs/${hash("a")}`, as(home))).status, 200, "owner's blob still there");

// A device token only works with the Access identity it belongs to.
for (const [label, jwt, token] of [
  ["colleague 1 device + colleague 2 identity", c2.jwt, c1.token],
  ["colleague 2 device + colleague 1 identity", c1.jwt, c2.token],
  ["owner device + colleague identity", c1.jwt, home.token],
  ["colleague device + owner identity", home.jwt, c1.token],
]) {
  for (const [m, p] of [["GET", "/v1/sync/events?after=0"], ["GET", "/v1/vault"], ["GET", "/v1/vault/server-key"], ["GET", `/v1/blobs/${hash("a")}`], ["GET", "/v1/me"]])
    assert.equal((await call(m, p, { jwt, token })).status, 403, `${label}: ${m} ${p}`);
  assert.equal((await call("POST", "/v1/sync/events", { jwt, token, body: { events: [{ id: "x", ciphertext: "x" }] } })).status, 403, `${label}: write`);
}

// Addresses that look like the alias or the owner do not map to the owner's account.
for (const e of [
  "work+etude@x.test", // plus address of the alias
  "work.@x.test", "w.ork@x.test", "work@x.test.corp.test", "work@sub.x.test", "work@x-test.test", // near misses
  "home+x@x.test", "home@x.test.evil", "other@x.test", // owner lookalikes and another address on the owner's domain
]) {
  const s = await signInAs(e);
  assert.notEqual(s.account.id, home.account.id, `${e} must not open the owner's account`);
  assert.equal(s.account.email, e, `${e} keeps its own account`);
  assert.deepEqual(await eventIds(s), [], `${e} starts empty`);
}
// An address with a space inside is not the alias either: it is no email at all for the alias map.
{
  const jwt = await jwtFor("work @x.test");
  const a = await call("GET", "/v1/auth/access", { jwt });
  assert.notEqual(a.data?.email, "home@x.test", "space inside the address does not map to the owner");
}

// A magic link or invite for a colleague opens only that colleague's account.
const ml = await (await fetch(S + "/admin/link", { method: "POST", headers: { authorization: `Bearer ${ADMIN}`, "content-type": "application/json" }, body: JSON.stringify({ email: c1.email, ttlHours: 1 }) })).json();
const mv = await call("POST", "/v1/auth/email/verify", { body: { token: ml.url.split("#link=")[1] } });
assert.equal(mv.data.account.id, c1.account.id, "magic link for colleague 1 opens colleague 1");
// The 6-digit e-mail code route is not open: no mail is sent and a code without a token is refused.
assert.equal((await call("POST", "/v1/auth/email/start", { body: { email: c2.email } })).status, 200, "start is a no-op");
assert.equal((await call("POST", "/v1/auth/email/verify", { body: { email: c2.email, code: "123456" } })).status, 400, "a code alone signs nobody in");
assert.equal((await call("POST", "/v1/auth/email/verify", { body: { token: "lnk_" + "0".repeat(64) } })).status, 401, "unknown link token");

// Two first sign-ins at the same moment (two tabs) give one account, not an error.
{
  const e = `parallel.${run}@corp.test`;
  const jwt = await jwtFor(e);
  const tokens = await Promise.all([1, 2, 3].map(async () => (await call("GET", "/v1/auth/access", { jwt })).data.token));
  const vs = await Promise.all(tokens.map((token) => call("POST", "/v1/auth/email/verify", { jwt, body: { token } })));
  assert.deepEqual(vs.map((v) => v.status), [200, 200, 200], "parallel first sign-ins all succeed");
  assert.equal(new Set(vs.map((v) => v.data.account.id)).size, 1, "parallel first sign-ins share one account");
}

// One account row per person; the alias still has none.
{
  const before = (await (await fetch(S + "/admin/stats", { headers: { authorization: `Bearer ${ADMIN}` } })).json()).accounts;
  assert.equal(before.filter((a) => a.email === c1.email).length, 1, "exactly one account row for colleague 1");
  assert.ok(!before.some((a) => a.email === "work@x.test"), "still no account for the alias");
}
console.log("colleagues: all checks passed");
