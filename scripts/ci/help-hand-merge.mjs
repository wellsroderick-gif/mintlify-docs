// @ts-check
/**
 * WR-48828 — check-only (and optional --merge --admin) hand merge for path-vetoed help lane PRs.
 *
 * Reuses predicates from help-merge-gate.mjs; does not duplicate WR-Games hand-merge.mjs.
 *
 * Usage:
 *   node scripts/ci/help-hand-merge.mjs --pr <n>            # check only
 *   node scripts/ci/help-hand-merge.mjs --pr <n> --merge --admin   # admin merge (Commander / routine)
 *
 * Exit: 0 CLEAR · 1 REFUSED · 2 usage · 3 ADMIN REQUIRED (check-only on a path-vetoed lane PR)
 *
 * Env: GITHUB_REPOSITORY; GH_TOKEN for reads and optional merge; LINEAR_API_KEY for ticket/blockers.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  CHECKS_WORKFLOW,
  adminMergeCommandLine,
  adminRequiredHandMergeText,
  isLaneBranch,
  judgeBlockers,
  judgeChecks,
  judgeLaneTicket,
  judgeMergeable,
  judgePaths,
  loadNeedsHumanInputChildNames,
  mergedKeys,
  readBlockers,
  readReleases,
  readTicket,
  ticketKeyOf,
  vetoedPaths,
} from "./help-merge-gate.mjs";

const FULL_SHA = /^[0-9a-f]{40}$/;

/**
 * Pure check outcome for tests and the CLI.
 * @param {{
 *   repo: string,
 *   pr: number,
 *   headRef: string,
 *   title: string,
 *   headSha: string,
 *   state: string,
 *   draft: boolean,
 *   baseRef: string,
 *   files: any[],
 *   runs: any[],
 *   mergeable: boolean | null,
 *   ticket: any,
 *   blockers: { blockers: any[], truncated: boolean },
 *   blockerCtx: { releases: any[], mergedKeys: Set<string> },
 *   needsHumanInputChildNames: string[],
 * }} input
 */
export function evaluateHandMergeCheck(input) {
  const refusals = [];
  const refuse = (/** @type {string} */ why) => {
    refusals.push(why);
    return { ok: false, refusals, adminRequired: false };
  };

  if (!isLaneBranch(input.headRef)) return refuse("not a cursor/wr-<n>- lane branch");
  if (input.state !== "OPEN") return refuse(`PR #${input.pr} is ${input.state}, not OPEN`);
  if (input.draft) return refuse(`PR #${input.pr} is a draft`);
  if (input.baseRef !== "main") return refuse(`PR #${input.pr} targets '${input.baseRef}', not 'main'`);
  if (!FULL_SHA.test(input.headSha)) return refuse(`PR #${input.pr} has no full head SHA`);

  const key = ticketKeyOf({ headRef: input.headRef, title: input.title });
  if (!key) return refuse(`PR #${input.pr} names no ticket on its branch`);

  const checks = judgeChecks(input.runs);
  if (!checks.ok) return refuse(checks.reason);

  const blockers = judgeBlockers(input.blockers, input.blockerCtx);
  if (!blockers.ok) return refuse(blockers.reason);

  const lane = judgeLaneTicket(input.ticket, input.headSha, {
    needsHumanInputChildNames: input.needsHumanInputChildNames,
    blockers: input.blockers,
    blockerCtx: input.blockerCtx,
  });
  if (!lane.ok) return refuse(lane.reason);

  const mergeable = judgeMergeable({ mergeable: input.mergeable });
  if (!mergeable.ok) return refuse(mergeable.reason);

  const paths = judgePaths(input.files);
  const vetoed = vetoedPaths(input.files);
  if (!paths.ok) {
    return {
      ok: true,
      refusals: [],
      adminRequired: true,
      key,
      vetoed,
      message: adminRequiredHandMergeText({
        pr: input.pr,
        key,
        vetoed,
        repo: input.repo,
        headSha: input.headSha,
      }),
      adminMergeLine: adminMergeCommandLine({ repo: input.repo, pr: input.pr, headSha: input.headSha }),
    };
  }

  return { ok: true, refusals: [], adminRequired: false, key };
}

/** @param {string} repo @param {string[]} args */
function gh(repo, args) {
  const r = spawnSync("gh", args, { encoding: "utf8" });
  if (r.status !== 0) return null;
  try {
    return JSON.parse(r.stdout);
  } catch {
    return r.stdout;
  }
}

/** @param {string} repo @param {number} pr */
function loadPr(repo, pr) {
  const json = gh(repo, ["pr", "view", String(pr), "-R", repo, "--json", "state,isDraft,baseRefName,headRefName,headRefOid,title"]);
  if (!json) return null;
  return {
    state: json.state,
    draft: json.isDraft,
    baseRef: json.baseRefName,
    headRef: json.headRefName,
    headSha: json.headRefOid,
    title: json.title,
  };
}

/** @param {string[]} argv */
export function parseArgs(argv) {
  const i = argv.indexOf("--pr");
  const pr = i >= 0 ? Number(argv[i + 1]) : NaN;
  const usage = "usage: node scripts/ci/help-hand-merge.mjs --pr <n> [--merge [--admin]]";
  if (!Number.isInteger(pr) || pr <= 0) return { error: usage };
  const unknown = argv.filter((a, j) => a.startsWith("--") && a !== "--pr" && a !== "--merge" && a !== "--admin" && j !== i + 1);
  if (unknown.length > 0) return { error: `unknown option ${unknown[0]}` };
  const merge = argv.includes("--merge");
  const admin = argv.includes("--admin");
  if (admin && !merge) return { error: `--admin needs --merge; ${usage}` };
  return { pr, merge, admin };
}

const args =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) ? parseArgs(process.argv.slice(2)) : null;

if (args && "error" in args) {
  console.error(args.error);
  process.exitCode = 2;
} else if (args) {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) {
    console.error("help-hand-merge: missing GITHUB_REPOSITORY");
    process.exitCode = 2;
  } else if (!process.env.LINEAR_API_KEY) {
    console.error("help-hand-merge: LINEAR_API_KEY required to read the ticket and blockers");
    process.exitCode = 1;
  } else {
    const info = loadPr(repo, args.pr);
    if (!info) {
      console.error(`help-hand-merge: could not read PR #${args.pr}`);
      process.exitCode = 1;
    } else {
      const files = gh(repo, ["api", `repos/${repo}/pulls/${args.pr}/files`, "--paginate"]) ?? [];
      const runs =
        gh(repo, [
          "api",
          `repos/${repo}/actions/workflows/${CHECKS_WORKFLOW}/runs?head_sha=${info.headSha}&event=pull_request&per_page=20`,
        ])?.workflow_runs ?? [];
      const mergeablePr = gh(repo, ["pr", "view", String(args.pr), "-R", repo, "--json", "mergeable"]);

      const run = async () => {
        const key = ticketKeyOf({ headRef: info.headRef, title: info.title });
        const ticket = key ? await readTicket(key) : null;
        const blockers = key ? await readBlockers(key) : { blockers: [], truncated: false };
        let needsHumanInputChildNames = [];
        try {
          needsHumanInputChildNames = await loadNeedsHumanInputChildNames();
        } catch {
          needsHumanInputChildNames = [];
        }
        const needsRelease = blockers.blockers
          .filter((b) => !b.labels.some((/** @type {string} */ n) => n.startsWith("repo:")))
          .map((b) => b.identifier);
        const merged = blockers.blockers.length ? await mergedKeys() : new Set();
        const blockerCtx = { releases: await readReleases(needsRelease), mergedKeys: merged };

        const r = evaluateHandMergeCheck({
          repo,
          pr: args.pr,
          headRef: info.headRef,
          title: info.title,
          headSha: info.headSha,
          state: info.state,
          draft: info.draft,
          baseRef: info.baseRef,
          files,
          runs,
          mergeable: mergeablePr?.mergeable ?? null,
          ticket,
          blockers,
          blockerCtx,
          needsHumanInputChildNames,
        });

        if (!r.ok) {
          console.error(`\nREFUSED -- PR #${args.pr}:`);
          for (const why of r.refusals) console.error(`  - ${why}`);
          process.exitCode = 1;
          return;
        }
        if (r.adminRequired) {
          console.log(r.message);
          if (args.merge) {
            if (!args.admin) {
              console.error("\n(--merge without --admin would be refused: path-vetoed help PRs need --admin)");
              process.exitCode = 1;
              return;
            }
            const argv = [
              "pr",
              "merge",
              String(args.pr),
              "-R",
              repo,
              "--squash",
              "--delete-branch",
              "--match-head-commit",
              info.headSha,
              "--admin",
            ];
            const mergeRun = spawnSync("gh", argv, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
            if (mergeRun.status !== 0) {
              console.error(mergeRun.stderr || mergeRun.stdout || "gh pr merge failed");
              process.exitCode = 1;
              return;
            }
            console.log(`MERGED PR #${args.pr} (${r.key}) with admin override.`);
            return;
          }
          process.exitCode = 3;
          return;
        }
        console.log(`CLEAR -- PR #${args.pr} (${r.key}) may land via the help merge gate sweep.`);
      };
      run().catch((e) => {
        console.error(`help-hand-merge crashed: ${e instanceof Error ? e.message : String(e)}`);
        process.exitCode = 1;
      });
    }
  }
}