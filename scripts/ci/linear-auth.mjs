// @ts-check
/**
 * WR-44366 — which credential mintlify help-merge uses for Linear (WR Maintenance OAuth or personal key).
 *
 * Rules mirror board-game-meetup-nexus scripts/linear/app-auth.mjs (W2 order):
 *   1. LINEAR_APP_AUTH_ENABLED exactly "false" -> personal key (fail-open kill switch).
 *   2. LINEAR_APP_ROLE unset or blank -> personal key.
 *   3. Role's LINEAR_APP_<ROLE>_CLIENT_ID and _SECRET both blank -> personal key.
 *   4. Only one of the two -> THROW (never half a credential).
 *   5. Both -> client-credentials Bearer token (scope read,write,app:assignable — same as every MAINT minter).
 *
 * Dependency-free: node built-ins + global fetch, like help-merge-gate.mjs.
 */

import { spawnSync } from "node:child_process";

export const LINEAR_GRAPHQL_URL = "https://api.linear.app/graphql";
export const LINEAR_OAUTH_TOKEN_URL = "https://api.linear.app/oauth/token";
export const LINEAR_OAUTH_REVOKE_URL = "https://api.linear.app/oauth/revoke";
/** Identical in every minter (board-game-meetup-nexus/scripts/linear/app-identities.mjs). */
export const LINEAR_APP_SCOPE = "read,write,app:assignable";
/** WR Maintenance app user id (board-game-meetup-nexus/scripts/linear/app-identities.mjs). */
export const MAINT_APP_USER_ID = "24b96e41-ad6b-47ef-9448-7740359d2ac4";

export const KILL_SWITCH_VAR = "LINEAR_APP_AUTH_ENABLED";
export const ROLE_VAR = "LINEAR_APP_ROLE";

/** @param {string} role */
function credentialNames(role) {
  const r = role.trim().toUpperCase();
  return { id: `LINEAR_APP_${r}_CLIENT_ID`, secret: `LINEAR_APP_${r}_CLIENT_SECRET` };
}

/**
 * Decide the credential. PURE.
 * @param {Record<string, string | undefined>} env
 * @returns {{ kind: "key", reason: string } | { kind: "app", clientId: string, clientSecret: string, role: string }}
 */
export function resolveLinearAuth(env) {
  if (env[KILL_SWITCH_VAR] === "false") {
    return { kind: "key", reason: `${KILL_SWITCH_VAR} is "false" (kill switch)` };
  }
  const rawRole = String(env[ROLE_VAR] ?? "").trim();
  if (!rawRole) return { kind: "key", reason: `${ROLE_VAR} is not set` };
  const role = rawRole.toUpperCase();
  const names = credentialNames(role);
  const clientId = String(env[names.id] ?? "").trim();
  const clientSecret = String(env[names.secret] ?? "").trim();
  if (!clientId && !clientSecret) {
    return { kind: "key", reason: `${ROLE_VAR}=${role} but ${names.id} and ${names.secret} are both absent` };
  }
  if (!clientId || !clientSecret) {
    throw new Error(
      `${ROLE_VAR}=${role}: ${clientId ? names.secret : names.id} is missing while ` +
        `${clientId ? names.id : names.secret} is set. Refusing to fall back to the personal key on half a credential.`,
    );
  }
  return { kind: "app", role, clientId, clientSecret };
}

/**
 * @param {{ get(name: string): string | null } | null | undefined} headers
 * @param {number} consecutive
 * @param {{ random?: () => number }} [opts]
 */
export function rateLimitWaitMs(headers, consecutive, { random = Math.random } = {}) {
  const limit = Number(headers?.get?.("x-ratelimit-requests-limit"));
  const msPerRequest = Number.isFinite(limit) && limit > 0 ? 3_600_000 / limit : 1_440;
  return Math.min(30_000, Math.max(2_000, Math.ceil(msPerRequest * 4)) * 2 ** consecutive) + Math.round(random() * 1_000);
}

/**
 * @param {number} consecutive
 * @param {{ random?: () => number }} [opts]
 */
export function transientWaitMs(consecutive, { random = Math.random } = {}) {
  return Math.min(30_000, Math.max(1_000, 1_000 * 2 ** consecutive)) + Math.round(random() * 500);
}

/** @param {number} status */
export function isTransientHttpStatus(status) {
  return [502, 503, 504].includes(status);
}

const RATE_LIMIT_BUDGET_MS = 120_000;
const MAX_TRANSIENT_RETRIES = 5;
let waitedMs = 0;
/** @type {string | null} */
let authorization = null;
/** @type {string | null} */
let token = null;
let revokeHooked = false;

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param {{ kind: "app", clientId: string, clientSecret: string, role: string }} plan
 * @param {typeof fetch} fetchFn
 */
async function mint(plan, fetchFn) {
  const basic = Buffer.from(`${plan.clientId}:${plan.clientSecret}`).toString("base64");
  /** @type {Response} */
  let res;
  try {
    res = await fetchFn(LINEAR_OAUTH_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: `Basic ${basic}` },
      body: new URLSearchParams({ grant_type: "client_credentials", scope: LINEAR_APP_SCOPE }).toString(),
    });
  } catch (e) {
    throw new Error(
      `WR Maintenance (${ROLE_VAR}=${plan.role}): the token mint did not answer (${e instanceof Error ? e.name : "error"}). ` +
        "Not falling back to the personal key.",
    );
  }
  /** @type {any} */
  const json = await res.json().catch(() => ({}));
  if (!res.ok || typeof json?.access_token !== "string") {
    throw new Error(
      `WR Maintenance: token mint refused (HTTP ${res.status}${json?.error ? ` ${json.error}` : ""}). ` +
        "Not falling back to the personal key; set LINEAR_APP_AUTH_ENABLED=false to force it.",
    );
  }
  return /** @type {string} */ (json.access_token);
}

function hookRevoke() {
  if (revokeHooked) return;
  revokeHooked = true;
  process.once("exit", () => {
    if (!token) return;
    const child =
      'let t="";process.stdin.setEncoding("utf8");process.stdin.on("data",(d)=>{t+=d}).on("end",()=>{' +
      `fetch(${JSON.stringify(LINEAR_OAUTH_REVOKE_URL)},{method:"POST",` +
      'headers:{"Content-Type":"application/x-www-form-urlencoded"},' +
      'body:new URLSearchParams({token:t.trim(),token_type_hint:"access_token"}).toString(),' +
      "signal:AbortSignal.timeout(4000)}).then((r)=>process.exit(r.ok?0:1),()=>process.exit(1))})";
    try {
      spawnSync(process.execPath, ["-e", child], { input: token, timeout: 6_000, stdio: ["pipe", "ignore", "ignore"] });
    } catch {
      // A token that is not revoked lapses in 30 days.
    }
  });
}

/**
 * Resolve and cache the Authorization header value for this process.
 * @param {Record<string, string | undefined>} [env]
 * @param {{ fetchFn?: typeof fetch, log?: (s: string) => void }} [opts]
 */
export async function linearAuthorization(env = process.env, { fetchFn = fetch, log = () => {} } = {}) {
  const plan = resolveLinearAuth(env);
  if (authorization) return authorization;
  if (plan.kind === "app") {
    token = await mint(plan, fetchFn);
    authorization = `Bearer ${token}`;
    hookRevoke();
    log(`help-merge-gate: Linear as WR Maintenance (app user ${MAINT_APP_USER_ID})`);
  } else {
    authorization = env.LINEAR_API_KEY ?? "";
    log(`help-merge-gate: Linear as the personal key — ${plan.reason}`);
  }
  return authorization;
}

/**
 * POST one Linear GraphQL query. Throws on HTTP error or errors[].
 * @param {string} query
 * @param {Record<string, any>} [variables]
 * @param {{ env?: Record<string, string | undefined>, fetchFn?: typeof fetch, log?: (s: string) => void }} [opts]
 */
export async function linearRequest(query, variables = {}, { env = process.env, fetchFn = fetch, log = () => {} } = {}) {
  let reminted = false;
  let refusals = 0;
  let transients = 0;
  for (;;) {
    const header = await linearAuthorization(env, { fetchFn, log });
    /** @type {Response} */
    let res;
    try {
      res = await fetchFn(LINEAR_GRAPHQL_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: header },
        body: JSON.stringify({ query, variables }),
      });
    } catch (e) {
      const wait = Math.min(transientWaitMs(transients), RATE_LIMIT_BUDGET_MS - waitedMs);
      if (wait < 500 || transients >= MAX_TRANSIENT_RETRIES) {
        throw new Error(
          `Linear: fetch failed (${e instanceof Error ? e.name : "error"}${e instanceof Error && e.message ? `: ${e.message}` : ""})`,
        );
      }
      transients += 1;
      waitedMs += wait;
      log(`help-merge-gate: Linear fetch error — waiting ${(wait / 1000).toFixed(1)}s (transient ${transients}/${MAX_TRANSIENT_RETRIES})`);
      await sleep(wait);
      continue;
    }
    /** @type {any} */
    const json = await res.json().catch(() => ({}));
    if (Array.isArray(json?.errors) && json.errors.some((/** @type {any} */ e) => e?.extensions?.code === "RATELIMITED")) {
      const wait = Math.min(rateLimitWaitMs(res.headers, refusals++), RATE_LIMIT_BUDGET_MS - waitedMs);
      if (wait < 2_000) throw new Error(`Linear: RATELIMITED — this run's ${RATE_LIMIT_BUDGET_MS / 1000}s wait budget is spent; the request did not run`);
      waitedMs += wait;
      log(`help-merge-gate: Linear RATELIMITED — waiting ${(wait / 1000).toFixed(1)}s`);
      await sleep(wait);
      continue;
    }
    const plan = resolveLinearAuth(env);
    if (res.status === 401 && plan.kind === "app" && !reminted) {
      reminted = true;
      authorization = null;
      token = null;
      continue;
    }
    if (isTransientHttpStatus(res.status)) {
      const wait = Math.min(transientWaitMs(transients), RATE_LIMIT_BUDGET_MS - waitedMs);
      if (wait < 500 || transients >= MAX_TRANSIENT_RETRIES) {
        throw new Error(`Linear: ${res.status} ${JSON.stringify(json.errors ?? json).slice(0, 300)}`);
      }
      transients += 1;
      waitedMs += wait;
      log(`help-merge-gate: Linear HTTP ${res.status} — waiting ${(wait / 1000).toFixed(1)}s (transient ${transients}/${MAX_TRANSIENT_RETRIES})`);
      await sleep(wait);
      continue;
    }
    if (!res.ok || json.errors) throw new Error(`Linear: ${res.status} ${JSON.stringify(json.errors ?? json).slice(0, 300)}`);
    return json.data;
  }
}

/** Test hook: forget the cached credential and the wait budget. */
export function resetLinearAuth() {
  authorization = null;
  token = null;
  waitedMs = 0;
}