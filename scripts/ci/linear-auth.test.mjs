// WR-44366 — mintlify help-merge Linear credential. `node --test scripts/ci/linear-auth.test.mjs`
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import {
  LINEAR_APP_SCOPE,
  LINEAR_OAUTH_TOKEN_URL,
  isTransientHttpStatus,
  linearAuthorization,
  linearRequest,
  rateLimitWaitMs,
  resetLinearAuth,
  resolveLinearAuth,
  transientWaitMs,
} from "./linear-auth.mjs";

const ID = "fixture-maint-id";
const SECRET = "fixture-maint-secret";
const APP = {
  LINEAR_API_KEY: "lin_api_fixture",
  LINEAR_APP_ROLE: "MAINT",
  LINEAR_APP_MAINT_CLIENT_ID: ID,
  LINEAR_APP_MAINT_CLIENT_SECRET: SECRET,
};

/** @param {{ mint?: any[], gql?: any[] }} script */
function router(script) {
  /** @type {Array<{ url: string, init: any }>} */
  const calls = [];
  let m = 0;
  let g = 0;
  const fetchFn = async (/** @type {string} */ url, /** @type {any} */ init) => {
    calls.push({ url, init });
    const list =
      url === LINEAR_OAUTH_TOKEN_URL
        ? script.mint ?? [{ status: 200, body: { access_token: "lin_oauth_fixture" } }]
        : script.gql ?? [{ status: 200, body: { data: { ok: 1 } } }];
    const a = list[Math.min(url === LINEAR_OAUTH_TOKEN_URL ? m++ : g++, list.length - 1)];
    return new Response(JSON.stringify(a.body), { status: a.status, headers: a.headers ?? {} });
  };
  return { fetchFn, calls };
}
const quiet = { log: () => {} };

beforeEach(() => resetLinearAuth());

test("the scope matches every other MAINT minter", () => {
  assert.equal(LINEAR_APP_SCOPE, "read,write,app:assignable");
});

test("resolveLinearAuth: kill switch, no role, absent creds, half, both", () => {
  assert.equal(resolveLinearAuth({ ...APP, LINEAR_APP_AUTH_ENABLED: "false" }).kind, "key");
  assert.equal(resolveLinearAuth({ ...APP, LINEAR_APP_AUTH_ENABLED: "False" }).kind, "app");
  assert.equal(resolveLinearAuth({ LINEAR_API_KEY: "k" }).kind, "key");
  assert.equal(
    resolveLinearAuth({
      LINEAR_APP_ROLE: "MAINT",
      LINEAR_APP_MAINT_CLIENT_ID: "",
      LINEAR_APP_MAINT_CLIENT_SECRET: "",
    }).kind,
    "key",
  );
  assert.throws(
    () => resolveLinearAuth({ LINEAR_APP_ROLE: "MAINT", LINEAR_APP_MAINT_CLIENT_ID: ID }),
    /CLIENT_SECRET is missing/,
  );
  assert.equal(resolveLinearAuth(APP).kind, "app");
});

test("as MAINT: Basic mint with the scope, then Bearer", async () => {
  const r = router({});
  const auth = await linearAuthorization(APP, { fetchFn: r.fetchFn, ...quiet });
  assert.equal(auth, "Bearer lin_oauth_fixture");
  const mints = r.calls.filter((c) => c.url === LINEAR_OAUTH_TOKEN_URL);
  assert.equal(mints.length, 1);
  assert.equal(new URLSearchParams(mints[0].init.body).get("scope"), LINEAR_APP_SCOPE);
  assert.equal(mints[0].init.headers.Authorization, `Basic ${Buffer.from(`${ID}:${SECRET}`).toString("base64")}`);
});

test("credentials absent: the personal key, raw", async () => {
  const r = router({});
  const auth = await linearAuthorization({ LINEAR_API_KEY: "lin_api_fixture" }, { fetchFn: r.fetchFn, ...quiet });
  assert.equal(auth, "lin_api_fixture");
  assert.equal(r.calls.length, 0);
});

test("linearRequest: Bearer on app path, key when role unset", async () => {
  const r = router({});
  await linearRequest("query{ a }", {}, { env: APP, fetchFn: r.fetchFn, ...quiet });
  assert.match(r.calls.at(-1)?.init.headers.Authorization ?? "", /^Bearer /);
  resetLinearAuth();
  const r2 = router({});
  await linearRequest("query{ b }", {}, { env: { LINEAR_API_KEY: "lin_api_fixture" }, fetchFn: r2.fetchFn, ...quiet });
  assert.equal(r2.calls[0].init.headers.Authorization, "lin_api_fixture");
});

test("a failed mint throws and never falls back to the key", async () => {
  const r = router({ mint: [{ status: 401, body: { error: "invalid_client" } }] });
  await assert.rejects(linearRequest("query{ a }", {}, { env: APP, fetchFn: r.fetchFn, ...quiet }), /Not falling back/);
});

test("transient status helper", () => {
  assert.ok(isTransientHttpStatus(503));
  assert.ok(!isTransientHttpStatus(400));
  assert.equal(transientWaitMs(0, { random: () => 0 }), 1000);
});

test("rate limit wait bounds", () => {
  const h = new Headers({ "x-ratelimit-requests-limit": "5000" });
  assert.equal(rateLimitWaitMs(h, 0, { random: () => 0 }), 2880);
});