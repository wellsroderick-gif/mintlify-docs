#!/usr/bin/env node
/**
 * Download the live WR-Games public OpenAPI document into openapi/wr-games-public-api-v1.json.
 * WR-91294 — keep the generated API reference current without hand-editing the help repo.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const LIVE_URL = "https://wr-games.com/api/v1/openapi.json";
const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const outPath = join(root, "openapi/wr-games-public-api-v1.json");

/**
 * @param {string} text
 */
function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

async function main() {
  const res = await fetch(LIVE_URL, {
    headers: { Accept: "application/json", "User-Agent": "wr-games-help-openapi-refresh" },
  });
  if (!res.ok) {
    console.error(`refresh-from-live: GET ${LIVE_URL} → ${res.status}`);
    process.exit(1);
  }
  const body = await res.text();
  try {
    JSON.parse(body);
  } catch {
    console.error("refresh-from-live: response is not JSON");
    process.exit(1);
  }
  const formatted = `${JSON.stringify(JSON.parse(body), null, 2)}\n`;
  let prior = "";
  try {
    prior = readFileSync(outPath, "utf8");
  } catch {
    prior = "";
  }
  const changed = sha256(prior) !== sha256(formatted);
  writeFileSync(outPath, formatted, "utf8");
  if (changed) {
    console.log(`refresh-from-live: updated ${outPath}`);
    process.exit(2);
  }
  console.log(`refresh-from-live: ${outPath} already matches live`);
}

main().catch((e) => {
  console.error(`refresh-from-live: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});