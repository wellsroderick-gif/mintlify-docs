// @ts-check
/**
 * Help-PR merge gate (WR-9862): the release-proof gate, the merge, and closing the help ticket.
 *
 * Runs ONLY from .github/workflows/auto-merge-help-prs.yml. That workflow is trusted: it starts
 * from `workflow_run`, `repository_dispatch`, `schedule`, `workflow_dispatch` and
 * `pull_request_target`, all of which run the definition on `main`. It checks out `main`, never a
 * PR's head, and it is the only place the
 * Linear key (Environment `linear-robot`, main only) can be read. The six content checks run in
 * help-pr-checks.yml, on the PR's code, with no secrets.
 *
 *   stall   Optional standalone path-hold stall scan (WR-48828); sweep runs the same scan at its tail.
 *   select  Count the open help PRs whose Help PR checks passed on their head, plus the open PRs
 *           whose branch names no ticket and whose no-ticket notice is missing or names an older
 *           head. GitHub reads only, no Linear key. The sweep job, which holds the key, runs only
 *           when this is non-zero.
 *   sweep   Each open help PR: from this repo, into main, not a draft, and its head branch names a
 *           ticket (`<prefix>/wr-<n>-...`, any one-segment prefix, WR-26613). The Help PR checks
 *           must have passed on its head. It must touch nothing under `.github/` or `scripts/`
 *           (this gate's own code merges by hand). Every blocker of its ticket must be spent.
 *           GitHub must call it mergeable. Then it is squash-merged, pinned to that head
 *           (`--match-head-commit`), and its ticket is closed (below). A PR that cannot merge gets
 *           ONE sticky comment saying why, rewritten only when the reason changes. After the
 *           merges, an open PR whose branch names NO ticket is never merged: it gets ONE sticky
 *           notice saying so (merge it by hand, or reopen it from a title that starts with
 *           `WR-####`), rewritten only when its head changes. A title key does not make a branch a
 *           help PR.
 *   close   A merged PR (PR_NUMBER, PR_HEAD_REF, PR_TITLE, PR_MERGE_SHA, from the event through
 *           `env:`): close the ticket it names. This is for merges this robot did not make. A merge
 *           made with GITHUB_TOKEN starts no workflow, so the sweep closes its own merges itself.
 *
 * LANE PRs (WR-35114). A head branch `cursor/wr-<n>-…` is a Cursor-builder lane PR: it merges only
 * when the ticket carries `review-pass`, none of the review-hold labels, and the newest
 * `<!-- wr-ca-review -->` comment's `Reviewed-SHA:` equals the PR head (same rule as command-admin).
 * After merge the ticket moves to Ready for Smoke Test. Every other ticket-named branch (Writer,
 * MCP, editor) keeps today's merge-on-green path and Done.
 *
 * WHY. Linear takes no action on pull requests into `main` (a No-action branch rule since
 * 2026-09-24), so a help ticket no longer closes itself when its PR merges; this does. `main` is
 * the live help site, so a merge is a release: a help ticket goes straight to Done. A WR-Games
 * ticket that a PR here happens to name is NEVER moved -- that is how WR-9774 was knocked out of
 * Ready for Smoke Test -- and gets one comment saying so.
 *
 * WHICH TICKET. The key in the head branch (`<prefix>/wr-<n>-...`), else the sole leading key the
 * title owns (vendored `titleStrongKeys`). Batch-leading titles without a ticket branch stay
 * ambiguous for single-ticket close/sweep. No key means no ticket: nothing to prove and nothing to close.
 *
 * RELEASE PROOF. A help ticket that is `blockedBy` WR-Games work must not publish before that work
 * is in production. `release-proof-core.mjs` beside this file is a BYTE-IDENTICAL vendored copy of
 * board-game-meetup-nexus `scripts/release/release-proof-core.mjs`, with `release-proof-cases.json`.
 * Never edit either here: they are re-vendored from that repo, whose custodian compares the blob
 * SHAs nightly.
 *
 * FAILS CLOSED. Anything the gate cannot read or parse is a HOLD, never a merge. There is no
 * package.json in this repo: node builtins and global fetch only.
 *
 * Env: GITHUB_REPOSITORY always; GH_TOKEN for select and sweep; LINEAR_API_KEY (the raw key, no
 * "Bearer") for sweep and close. HELP_MERGE_GATE_DRY_RUN=1 reads everything and writes nothing.
 *
 * Tests: node --test scripts/ci/help-merge-gate.test.mjs
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

import { manifestFrom, membersFrom, proofFromReleases } from "./release-proof-core.mjs";
import { titleStrongKeys } from "./ticket-ownership-core.mjs";

export const CHECKS_WORKFLOW = "help-pr-checks.yml";
export const HOLD_MARKER = "<!-- wr-help-merge-gate -->";
export const NO_TICKET_MARKER = "<!-- wr-help-merge-gate-no-ticket -->";
export const CLOSE_MARKER = "<!-- wr-help-merge-gate-close -->";
export const HELP_LABELS = Object.freeze(["repo:mintlify-docs", "help-content", "changelog"]);
export const HELP_PROJECT = "Helpdesk & Support Integration";
export const REPO_LABEL = "repo:mintlify-docs";
export const TERMINAL_STATE_TYPES = Object.freeze(["completed", "canceled", "duplicate"]);
/** What an auto-merged PR may never touch: the workflows, and the code this gate runs. */
export const VETO_PREFIXES = Object.freeze([".github/", "scripts/"]);
/** Cursor-builder lane branch shape (WR-35114). */
export const LANE_BRANCH_RE = /^cursor\/wr-(\d+)-/i;
export const PASS_LABEL = "review-pass";
export const HOLD_LABELS = Object.freeze(["review-blocked", "needs-scope"]);
export const NEEDS_HUMAN_INPUT_GROUP_NAME = "Needs Human Input";
export const FLAT_NEEDS_HUMAN_INPUT_LABEL = "needs-human-input";
export const WAITING_ON_FIX_LABEL = "waiting-on-fix";
/** Stub in offline tests; production resolves the Linear label group at I/O time. */
export const NEEDS_HUMAN_INPUT_STATUS_NAMES = Object.freeze([
  "unanswered",
  "action-owed",
  "answered",
  WAITING_ON_FIX_LABEL,
]);
export const REVIEW_MARKER = "<!-- wr-ca-review -->";
export const SMOKE_STATE = "Ready for Smoke Test";
/** Path-held lane PR stall alarm (WR-48828). */
export const PATH_STALL_MARKER = "<!-- wr-help-path-stall -->";
export const STALL_ALARM_HOURS = 24;
const VERDICT_PASS_RE = /^\*\*Review \(command-admin\):\*\*\s*pass\s*$/im;
const REVIEWED_SHA_RE = /^Reviewed-SHA:\s*([0-9a-f]{40})\s*$/im;
const FULL_SHA = /^[0-9a-f]{40}$/i;

// ---- pure decisions -----------------------------------------------------------------------------

/**
 * True when the head branch is a Cursor-builder lane PR (`cursor/wr-<n>-…`).
 * @param {string | null | undefined} ref
 */
export function isLaneBranch(ref) {
  return LANE_BRANCH_RE.test(String(ref ?? ""));
}

/**
 * The ticket a head branch names: `<prefix>/wr-<n>-...` for any one-segment prefix, or null.
 * @param {string | null | undefined} ref
 */
export function keyFromBranch(ref) {
  const m = /^[a-z0-9._-]+\/wr-(\d+)(?:-|$)/i.exec(String(ref ?? ""));
  return m ? `WR-${Number(m[1])}` : null;
}

/**
 * Ticket keys a merged help PR into `main` released: its branch key (help `keyFromBranch`) plus every
 * leading key the title owns (`titleStrongKeys`). Same shape as command-admin `keysFromMergedPr`.
 * @param {string | null | undefined} headRef
 * @param {string | null | undefined} title
 * @returns {Set<string>}
 */
export function keysFromMergedHelpPr(headRef, title) {
  const keys = new Set();
  const fromBranch = keyFromBranch(headRef);
  if (fromBranch) keys.add(fromBranch);
  for (const k of titleStrongKeys(title)) {
    keys.add(k);
  }
  return keys;
}

/**
 * The ticket a PR names for close/sweep: branch key first; else the sole `titleStrongKeys` result.
 * Batch-leading titles with no ticket branch stay ambiguous (null).
 * @param {{ headRef?: string | null, title?: string | null }} pr
 */
export function ticketKeyOf({ headRef, title }) {
  const fromBranch = keyFromBranch(headRef);
  if (fromBranch) return fromBranch;
  const owned = titleStrongKeys(title);
  return owned.length === 1 ? owned[0] : null;
}

/** Open, not a draft, into main, from this repo. @param {any} p @param {string} repo */
function openSameRepoIntoMain(p, repo) {
  return p?.state === "open" && p?.draft !== true && p?.base?.ref === "main" && p?.head?.repo?.full_name === repo;
}

/**
 * Open help PRs this gate may consider: into main, from this repo, not a draft, and a head branch
 * that names a ticket. Only the branch counts: a title key alone leaves the PR to a human.
 * @param {any[]} prs GitHub REST `pulls` objects
 * @param {string} repo `owner/name`
 */
export function helpCandidates(prs, repo) {
  return (prs ?? [])
    .filter((p) => openSameRepoIntoMain(p, repo) && keyFromBranch(p?.head?.ref) !== null)
    .sort((a, b) => Number(a.number) - Number(b.number));
}

/**
 * The PRs the gate will never merge because their branch names no ticket: same filter, no key.
 * @param {any[]} prs GitHub REST `pulls` objects
 * @param {string} repo `owner/name`
 */
export function noTicketPrs(prs, repo) {
  return (prs ?? [])
    .filter((p) => openSameRepoIntoMain(p, repo) && keyFromBranch(p?.head?.ref) === null)
    .sort((a, b) => Number(a.number) - Number(b.number));
}

/**
 * What a no-ticket PR's notice needs: "post" (none yet), "none" (it names this head) or
 * "rewrite" (it names an older head). Posted once, rewritten only when the head moves.
 * @param {Array<{ id?: number, body?: string }>} comments GitHub REST `issues/<n>/comments`
 * @param {string} headSha
 */
export function noTicketDecision(comments, headSha) {
  const mine = (comments ?? []).find((c) => String(c?.body ?? "").includes(NO_TICKET_MARKER));
  if (!mine) return { action: "post", commentId: null };
  return String(mine.body).includes(headSha) ? { action: "none", commentId: mine.id ?? null } : { action: "rewrite", commentId: mine.id ?? null };
}

/** The number select hands the workflow: green help PRs plus no-ticket notices due. @param {{ ready: number, noticesDue: number }} a */
export function wakeCount({ ready, noticesDue }) {
  return ready + noticesDue;
}

/**
 * The path veto. A PR that edits a workflow or this gate's own code is merged by a human, so no
 * auto-merged PR can change what runs with the Linear key.
 * @param {Array<{ filename?: string, previous_filename?: string }>} files GitHub REST `pulls/<n>/files`
 */
export function judgePaths(files) {
  const vetoed = vetoedPaths(files);
  const hit = vetoed[0];
  return hit ? { ok: false, reason: `it touches \`${hit}\`, and workflow or script changes merge by hand` } : { ok: true, reason: "content only" };
}

/**
 * Every path under the help merge gate's veto prefixes touched by this PR.
 * @param {Array<{ filename?: string, previous_filename?: string }>} files
 */
export function vetoedPaths(files) {
  const names = [...new Set((files ?? []).flatMap((f) => [f?.filename, f?.previous_filename]).filter(Boolean).map(String))];
  return names.filter((n) => VETO_PREFIXES.some((p) => n.startsWith(p))).sort();
}

/**
 * The head's Help PR checks. The NEWEST run on this SHA decides, and it must have COMPLETED with
 * `success`. No run, a run still going, or any other conclusion holds.
 * @param {any[]} runs GitHub REST `actions/workflows/<file>/runs` workflow_runs
 */
export function judgeChecks(runs) {
  const newest = [...(runs ?? [])].sort(
    (a, b) => Date.parse(b?.created_at ?? "") - Date.parse(a?.created_at ?? "") || Number(b?.id ?? 0) - Number(a?.id ?? 0),
  )[0];
  if (!newest) return { ok: false, reason: "no Help PR checks run on the head yet" };
  if (newest.status !== "completed") return { ok: false, reason: "Help PR checks still running" };
  return newest.conclusion === "success" ? { ok: true, reason: "checks green" } : { ok: false, reason: `Help PR checks ${newest.conclusion}` };
}

/**
 * GitHub mergeability: REST `mergeable` booleans, `mergeable_state: dirty`, and `gh pr view --json
 * mergeable` string enums (MERGEABLE / CONFLICTING / UNKNOWN). Unknown holds (WR-68160).
 * @param {any} pr GitHub REST or CLI PR fields
 */
export function judgeMergeable(pr) {
  const state = String(pr?.mergeable_state ?? "").toLowerCase();
  if (state === "dirty") return { ok: false, reason: "it does not merge cleanly into main" };
  const raw = pr?.mergeable;
  if (raw === true) return { ok: true, reason: "mergeable" };
  if (raw === false) return { ok: false, reason: "it does not merge cleanly into main" };
  if (typeof raw === "string") {
    const s = raw.toUpperCase();
    if (s === "MERGEABLE") return { ok: true, reason: "mergeable" };
    if (s === "CONFLICTING") return { ok: false, reason: "it does not merge cleanly into main" };
  }
  return { ok: false, reason: "GitHub has not worked out whether it merges cleanly yet" };
}

/**
 * Is ONE blocker spent? By its own repo's release rule, never by state alone.
 *   - no `repo:*` label (WR-Games): a verified WR-Games release proves it, or Done with `auto-merged`
 *     (develop-shipped while `verify-blocked` blocks release proof);
 *   - `repo:mintlify-docs`: Done AND a merged PR here that names it -- `main` is the live site, so
 *     that merge was its release;
 *   - any other `repo:*` label, or anything unreadable: NOT spent.
 * Canceled is never spent on either arm.
 * @param {{ identifier?: string, stateType?: string, labels?: string[] }} blocker
 * @param {{ releases: any[], mergedKeys: Set<string>, parents?: Record<string, string | null | undefined> }} ctx
 */
export function blockerSpent(blocker, ctx) {
  const key = blocker?.identifier;
  if (!key || typeof blocker?.stateType !== "string") return { spent: false, reason: `${key ?? "?"}: unreadable` };
  const repo = (blocker.labels ?? []).filter((n) => String(n).trim().toLowerCase().startsWith("repo:"));
  if (repo.length === 0) {
    const p = proofFromReleases(key, ctx.releases, ctx.parents ?? {});
    if (p.proven) {
      return { spent: true, reason: `${key}: shipped in ${p.release}` };
    }
    if (blocker.stateType === "completed" && (blocker.labels ?? []).includes("auto-merged")) {
      return { spent: true, reason: `${key}: develop-shipped (auto-merged label)` };
    }
    return { spent: false, reason: `${key}: not in a verified WR-Games release yet (${p.reason})` };
  }
  if (repo.length === 1 && repo[0] === REPO_LABEL) {
    const ok = blocker.stateType === "completed" && ctx.mergedKeys.has(key);
    return { spent: ok, reason: ok ? `${key}: merged here` : `${key}: not merged here yet (state ${blocker.stateType})` };
  }
  return { spent: false, reason: `${key}: ${repo.join(", ")} has no release rule this gate can read` };
}

/**
 * @param {{ blockers: any[], truncated: boolean } | null} blockers
 * @param {{ releases: any[], mergedKeys: Set<string>, parents?: Record<string, string | null | undefined> }} ctx
 */
export function judgeBlockers(blockers, ctx) {
  if (!blockers) return { ok: false, reason: "its blockers could not be read" };
  if (blockers.truncated) return { ok: false, reason: "its blocker list was truncated" };
  const live = blockers.blockers.map((b) => blockerSpent(b, ctx)).filter((r) => !r.spent);
  return live.length ? { ok: false, reason: `live blocker(s): ${live.map((r) => r.reason).join("; ")}` } : { ok: true, reason: "no live blocker" };
}

/** @param {any} issue */
export function labelNames(issue) {
  return (issue?.labels?.nodes ?? []).map((/** @type {any} */ l) => l?.name).filter((/** @type {any} */ n) => typeof n === "string");
}

/**
 * `Reviewed-SHA` from the NEWEST review-gate verdict comment, or null.
 * @param {Array<{ body?: string | null, createdAt?: string | null }>} comments
 */
export function newestReviewedSha(comments) {
  const verdicts = (comments ?? [])
    .filter((c) => String(c?.body ?? "").includes(REVIEW_MARKER))
    .sort((a, b) => Date.parse(b?.createdAt ?? "") - Date.parse(a?.createdAt ?? ""));
  if (verdicts.length === 0) return null;
  const m = REVIEWED_SHA_RE.exec(String(verdicts[0].body ?? ""));
  return m ? m[1].toLowerCase() : null;
}

/**
 * When the newest command-admin review verdict passed (for stall age).
 * @param {Array<{ body?: string | null, createdAt?: string | null }>} comments
 */
export function reviewPassVerdictAt(comments) {
  const verdicts = (comments ?? [])
    .filter((c) => String(c?.body ?? "").includes(REVIEW_MARKER))
    .sort((a, b) => Date.parse(b?.createdAt ?? "") - Date.parse(a?.createdAt ?? ""));
  if (verdicts.length === 0) return null;
  const body = String(verdicts[0].body ?? "");
  if (!VERDICT_PASS_RE.test(body)) return null;
  const t = Date.parse(verdicts[0]?.createdAt ?? "");
  return Number.isFinite(t) ? t : null;
}

/**
 * @param {string[]} issueLabelNames
 * @param {string[]} groupChildNames
 */
export function needsHumanInputHoldHits(issueLabelNames, groupChildNames) {
  const hits = [];
  if (issueLabelNames.includes(FLAT_NEEDS_HUMAN_INPUT_LABEL)) hits.push(FLAT_NEEDS_HUMAN_INPUT_LABEL);
  for (const child of groupChildNames) {
    if (issueLabelNames.includes(child)) hits.push(child);
  }
  return hits;
}

/**
 * NHI labels that block lane merge. Omits flat `needs-human-input` and `waiting-on-fix` when every
 * blocker is spent (WR-59877-S1). Fails closed when `waiting-on-fix` is present but blockers are omitted.
 * @param {string[]} issueLabelNames
 * @param {string[]} groupChildNames
 * @param {{ blockers: any[], truncated: boolean } | null | undefined} blockers
 * @param {{ releases: any[], mergedKeys: Set<string> }} [blockerCtx]
 * @returns {{ ok: true, holds: string[] } | { ok: false, reason: string }}
 */
export function mergeBlockingNhiHolds(issueLabelNames, groupChildNames, blockers, blockerCtx) {
  let nhiHolds = needsHumanInputHoldHits(issueLabelNames, groupChildNames);
  if (!issueLabelNames.includes(WAITING_ON_FIX_LABEL)) {
    return { ok: true, holds: nhiHolds };
  }
  if (blockers === undefined) {
    return { ok: false, reason: "waiting-on-fix hold: blockers not supplied" };
  }
  const verdict = judgeBlockers(blockers, blockerCtx ?? { releases: [], mergedKeys: new Set() });
  if (!verdict.ok) {
    return { ok: true, holds: nhiHolds };
  }
  nhiHolds = nhiHolds.filter((h) => h !== FLAT_NEEDS_HUMAN_INPUT_LABEL && h !== WAITING_ON_FIX_LABEL);
  return { ok: true, holds: nhiHolds };
}

/**
 * @param {any} data GraphQL `issueLabels` connection payload
 * @returns {string[]}
 */
export function parseNeedsHumanInputChildNames(data) {
  const names = (data?.issueLabels?.nodes ?? [])
    .map((/** @type {any} */ n) => n?.name)
    .filter((/** @type {any} */ n) => typeof n === "string");
  if (names.length === 0) {
    throw new Error(`label group "${NEEDS_HUMAN_INPUT_GROUP_NAME}" resolved to no labels`);
  }
  return names;
}

/**
 * Lane PR ticket gate (command-admin `judgeTicket` merge mode, WR-35114). Writer and other branches
 * skip this entirely.
 * @param {any} issue Linear issue with state, labels, comments
 * @param {string} headSha
 * @param {{
 *   needsHumanInputChildNames?: string[] | null,
 *   blockers?: { blockers: any[], truncated: boolean } | null,
 *   blockerCtx?: { releases: any[], mergedKeys: Set<string> },
 * }} [opts]
 */
export function judgeLaneTicket(issue, headSha, opts = {}) {
  if (!issue) return { ok: false, reason: "ticket unreadable" };
  const type = issue?.state?.type ?? null;
  if (typeof type !== "string") return { ok: false, reason: "ticket state unreadable" };
  if (TERMINAL_STATE_TYPES.includes(type)) return { ok: false, reason: `ticket is ${issue.state.name ?? type}` };
  const names = labelNames(issue);
  if (!names.includes(REPO_LABEL)) return { ok: false, reason: `ticket lacks ${REPO_LABEL}` };
  const groupChildNames = opts.needsHumanInputChildNames;
  if (!Array.isArray(groupChildNames) || groupChildNames.length === 0) {
    return { ok: false, reason: "Needs Human Input label group unreadable" };
  }
  const holds = HOLD_LABELS.filter((h) => names.includes(h));
  const nhiResult = mergeBlockingNhiHolds(names, groupChildNames, opts.blockers, opts.blockerCtx);
  if (!nhiResult.ok) return nhiResult;
  const allHolds = [...holds, ...nhiResult.holds];
  if (allHolds.length) return { ok: false, reason: `ticket carries ${allHolds.join(", ")}` };
  if (!names.includes(PASS_LABEL)) return { ok: false, reason: "no review-pass yet" };
  const reviewed = newestReviewedSha(issue?.comments?.nodes ?? []);
  if (!reviewed) return { ok: false, reason: "no Reviewed-SHA on the newest review verdict" };
  if (reviewed !== String(headSha ?? "").toLowerCase()) {
    return { ok: false, reason: `review-pass is for ${reviewed.slice(0, 8)}, head is ${String(headSha).slice(0, 8)}` };
  }
  return { ok: true, reason: "ticket ok" };
}

/**
 * Sweep gate for lane branches only; non-lane ticket-named branches stay merge-eligible here.
 * @param {string | null | undefined} headRef
 * @param {any} issue
 * @param {string} headSha
 * @param {{
 *   needsHumanInputChildNames?: string[] | null,
 *   blockers?: { blockers: any[], truncated: boolean } | null,
 *   blockerCtx?: { releases: any[], mergedKeys: Set<string> },
 * }} [opts]
 */
export function laneSweepTicketGate(headRef, issue, headSha, opts = {}) {
  if (!isLaneBranch(headRef)) return { ok: true, reason: "not a lane branch" };
  return judgeLaneTicket(issue, headSha, opts);
}

/**
 * Path-held lane PR stall alarm (WR-48828). Unlike command-admin `stallAlarmEligible`, a path veto
 * always leaves `<!-- wr-help-merge-gate -->` on the PR — that hold does not suppress this alarm.
 * @param {{
 *   ticket: any,
 *   headSha: string,
 *   pathsVeto: boolean,
 *   checksOk: boolean,
 *   liveBlocker: boolean,
 *   nowMs: number,
 *   needsHumanInputChildNames?: string[],
 *   blockers?: { blockers: any[], truncated: boolean } | null,
 *   blockerCtx?: { releases: any[], mergedKeys: Set<string> },
 * }} args
 */
export function pathStallEligible({
  ticket,
  headSha,
  pathsVeto,
  checksOk,
  liveBlocker,
  nowMs,
  needsHumanInputChildNames = [],
  blockers,
  blockerCtx,
}) {
  if (!pathsVeto) return { eligible: false, reason: "no path veto" };
  if (!checksOk) return { eligible: false, reason: "Help PR checks not green" };
  if (liveBlocker) return { eligible: false, reason: "live blocker" };
  const lane = judgeLaneTicket(ticket, headSha, { needsHumanInputChildNames, blockers, blockerCtx });
  if (!lane.ok) return { eligible: false, reason: `ticket: ${lane.reason}` };
  const reviewedAt = reviewPassVerdictAt(ticket?.comments?.nodes ?? []);
  if (reviewedAt === null) return { eligible: false, reason: "no review-pass verdict timestamp" };
  const ageH = (nowMs - reviewedAt) / (60 * 60 * 1000);
  if (ageH < STALL_ALARM_HOURS) return { eligible: false, reason: `review-pass only ${ageH.toFixed(1)}h ago` };
  return { eligible: true, reason: `review-pass ${ageH.toFixed(1)}h ago`, reviewedAt, ageH };
}

/**
 * @param {{ prNumber: number, headRef: string, url: string, ageH: number, vetoed: string[] }} args
 */
export function pathStallCommentBody({ prNumber, headRef, url, ageH, vetoed }) {
  return [
    PATH_STALL_MARKER,
    `**Help path-hold stall** — PR #${prNumber} (\`${headRef}\`) has been green and \`review-pass\` for about ${ageH.toFixed(0)} hours, but the help merge gate still path-holds it (\`${vetoed.join("`, `")}\`). \`GITHUB_TOKEN\` cannot merge workflow or script changes; a desktop admin must.`,
    "",
    `**Morning Fleet Digest:** include this ticket under help-center path-hold stalls (review-pass + path veto + checks green, ≥ ${STALL_ALARM_HOURS}h).`,
    "",
    `PR: ${url}`,
  ].join("\n");
}

/**
 * Exactly one admin-merge line for a path-vetoed lane PR (WR-48828 contract for WR-48829).
 * @param {{ repo: string, pr: number, headSha: string }} o
 */
export function adminMergeCommandLine({ repo, pr, headSha }) {
  return `gh pr merge ${pr} -R ${repo} --squash --delete-branch --match-head-commit ${headSha} --admin`;
}

/**
 * @param {{ pr: number, key: string, vetoed: string[], repo: string, headSha: string }} o
 */
export function adminRequiredHandMergeText({ pr, key, vetoed, repo, headSha }) {
  return [
    `ADMIN REQUIRED -- PR #${pr} (${key}) passes every help gate, but the help merge gate path-vetoes: ${vetoed.join(", ")}.`,
    "GitHub Actions cannot admin-merge these paths. Commander or the admin-merge-runner desktop routine runs exactly this one line:",
    `  ${adminMergeCommandLine({ repo, pr, headSha })}`,
  ].join("\n");
}

/**
 * What a merged PR does to the ticket it names.
 *   "none"    no ticket (no key, or the key reads as nothing)
 *   "skip"    already completed, canceled or duplicate
 *   "close"   a help ticket on a non-lane branch -> Done
 *   "smoke"   a help ticket on a `cursor/wr-<n>-` lane branch -> Ready for Smoke Test
 *   "comment" anything else -- a WR-Games ticket is never moved from here, only told, once
 * @param {any} issue Linear issue with state{type}, labels{nodes{name}}, project{name}
 * @param {string | null | undefined} [headRef]
 */
export function closeDecision(issue, headRef) {
  if (!issue) return "none";
  if (TERMINAL_STATE_TYPES.includes(issue?.state?.type)) return "skip";
  const names = (issue?.labels?.nodes ?? []).map((/** @type {any} */ l) => l?.name);
  if (HELP_LABELS.some((l) => names.includes(l)) || issue?.project?.name === HELP_PROJECT) {
    return isLaneBranch(headRef) ? "smoke" : "close";
  }
  return "comment";
}

/** @param {{ reason: string, headSha: string, at: string }} a */
export function holdCommentBody({ reason, headSha, at }) {
  return [
    HOLD_MARKER,
    `**Help merge gate: holding.** ${reason[0].toUpperCase()}${reason.slice(1)}.`,
    "",
    `Head \`${headSha}\`, checked ${at}. The gate looks again after Help PR checks finish, when WR-Games sends a help-merge wake (help-merge-review-pass or help-merge-release-unblock), or on the hourly schedule backstop; this comment is rewritten in place when the reason changes.`,
  ].join("\n");
}

/** @param {{ headSha: string }} a */
export function noTicketCommentBody({ headSha }) {
  return [
    NO_TICKET_MARKER,
    "**Help merge gate: not merging this one.** Its branch names no ticket, so the gate will not merge it.",
    "",
    "Merge it by hand, or reopen it from a Mintlify title that starts with `WR-####` so the branch gets the key.",
    "",
    `Head \`${headSha}\`. This comment is rewritten only when the head changes.`,
  ].join("\n");
}

/** @param {{ prNumber: number, mergeSha: string, repo: string }} a */
export function closedCommentBody({ prNumber, mergeSha, repo }) {
  return [
    `${CLOSE_MARKER} #${prNumber}`,
    `**Published.** ${repo} PR #${prNumber} merged into \`main\` as \`${mergeSha}\`. \`main\` is the live help site, so this ticket is done.`,
  ].join("\n");
}

/** @param {{ prNumber: number, mergeSha: string, repo: string }} a */
export function smokeCommentBody({ prNumber, mergeSha, repo }) {
  return [
    `${CLOSE_MARKER} #${prNumber}`,
    `**Published.** ${repo} PR #${prNumber} merged into \`main\` as \`${mergeSha}\`. \`main\` is the live help site.`,
    "",
    `Moved to **${SMOKE_STATE}**. The release tick opens this ticket's Post-Build for Commander's smoke; closing that moves it to Done.`,
  ].join("\n");
}

/** @param {{ prNumber: number, repo: string }} a */
export function notHelpTicketBody({ prNumber, repo }) {
  return [
    `${CLOSE_MARKER} #${prNumber}`,
    `**Not moved.** ${repo} PR #${prNumber} merged and names this ticket, but this is not a help ticket: no help-content, changelog or repo:mintlify-docs label, and not in ${HELP_PROJECT}.`,
    "",
    "A PR in the help repo names only its own help ticket. This ticket's state is unchanged.",
  ].join("\n");
}

// ---- I/O ------------------------------------------------------------------------------------------

const REPO = process.env.GITHUB_REPOSITORY ?? "";
const DRY = process.env.HELP_MERGE_GATE_DRY_RUN === "1";
const log = (/** @type {string} */ m) => console.log(m);
const errText = (/** @type {unknown} */ e) => (e instanceof Error ? e.message : String(e));

/** @param {string} path @param {{ method?: string, body?: any }} [opts] */
async function gh(path, opts = {}) {
  const res = await fetch(`https://api.github.com/${path}`, {
    method: opts.method ?? "GET",
    headers: {
      Authorization: `Bearer ${process.env.GH_TOKEN}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(opts.body ? { "Content-Type": "application/json" } : {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(`GitHub ${opts.method ?? "GET"} ${path} -> ${res.status}: ${json?.message ?? text.slice(0, 200)}`);
  return json;
}

/** @param {string} query @param {Record<string, any>} [variables] */
async function linear(query, variables = {}) {
  const res = await fetch("https://api.linear.app/graphql", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: process.env.LINEAR_API_KEY ?? "" },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (!res.ok || json.errors) throw new Error(`Linear ${res.status}: ${JSON.stringify(json.errors ?? json).slice(0, 300)}`);
  return json.data;
}

/**
 * Every node of a Linear connection. Hitting the page cap returns `truncated`, never a short list.
 * @param {string} query @param {Record<string, any>} vars @param {(d: any) => any} pick
 */
async function linearAll(query, vars, pick, maxPages = 20) {
  /** @type {any[]} */
  const out = [];
  let after = null;
  for (let i = 0; i < maxPages; i++) {
    const conn = pick(await linear(query, { ...vars, after }));
    if (!conn) throw new Error("Linear returned no connection");
    out.push(...(conn.nodes ?? []));
    if (!conn.pageInfo?.hasNextPage) return { nodes: out, truncated: false };
    after = conn.pageInfo.endCursor;
  }
  return { nodes: out, truncated: true };
}

/** @type {string[] | null} */
let cachedNeedsHumanInputChildNames = null;

export async function loadNeedsHumanInputChildNames() {
  if (!cachedNeedsHumanInputChildNames) {
    const data = await linear(
      `query($name:String!){ issueLabels(filter:{ parent:{ name:{ eq:$name } } }, first:50){ nodes{ name } } }`,
      { name: NEEDS_HUMAN_INPUT_GROUP_NAME },
    );
    cachedNeedsHumanInputChildNames = parseNeedsHumanInputChildNames(data);
  }
  return cachedNeedsHumanInputChildNames;
}

/** @param {string} key */
export async function readTicket(key) {
  const d = await linear(
    `query($id:String!){ issue(id:$id){ id identifier team{ key } state{ name type } labels{ nodes{ name } } project{ name } comments(first:50){ nodes{ body createdAt } } } }`,
    { id: key },
  ).catch((e) => {
    if (/not found|entity not found/i.test(errText(e))) return null;
    throw e;
  });
  return d?.issue ?? null;
}

/** Blockers are `inverseRelations` of type `blocks`: the `issue` on that edge blocks this one. @param {string} key */
export async function readBlockers(key) {
  const r = await linearAll(
    `query($id:String!, $after:String){ issue(id:$id){ inverseRelations(first:100, after:$after){ nodes{ type issue{ identifier state{ type } labels{ nodes{ name } } } } pageInfo{ hasNextPage endCursor } } } }`,
    { id: key },
    (x) => x?.issue?.inverseRelations,
  );
  return {
    truncated: r.truncated,
    blockers: r.nodes
      .filter((n) => n?.type === "blocks" && n.issue)
      .map((n) => ({
        identifier: n.issue.identifier,
        stateType: n.issue.state?.type,
        labels: (n.issue.labels?.nodes ?? []).map((/** @type {any} */ l) => l.name),
      })),
  };
}

/** @type {{ fingerprint: string, releases: any[], parents: Record<string, string> } | null} */
let blockerProofCache = null;

/** Completed Releases project issues (no comments). Cached for the current sweep invocation. */
async function readCompletedReleaseNodes() {
  const all = await linearAll(
    `query($after:String){ issues(filter:{ project:{ name:{ eq:"Releases" } }, state:{ type:{ eq:"completed" } } }, first:100, after:$after){ nodes{ identifier description state{ type } project{ name } } pageInfo{ hasNextPage endCursor } } }`,
    {},
    (x) => x?.issues,
  );
  if (all.truncated) throw new Error("the Releases list was truncated");
  return all.nodes;
}

/**
 * WR-47003 — release proof inputs for WR-Games blockers (direct manifest + batch/consolidation members).
 * Caches the completed-Releases scan and manifest-parent descriptions for one sweep run.
 * @param {string[]} needsRelease blocker keys with no `repo:*` label
 * @param {Set<string>} mergedKeys
 */
export async function buildBlockerCtx(needsRelease, mergedKeys) {
  const keys = [...new Set(needsRelease)];
  if (keys.length === 0) return { releases: [], mergedKeys, parents: {} };
  const fingerprint = keys.slice().sort().join("\n");
  if (!blockerProofCache || blockerProofCache.fingerprint !== fingerprint) {
    const nodes = await readCompletedReleaseNodes();
    /** @type {Map<string, string[]>} */
    const manifestKeysOf = new Map(nodes.map((n) => [n.identifier, manifestFrom(n.description ?? "")]));
    const leadingManifestKeys = new Set([...manifestKeysOf.values()].flat());
    /** @type {Record<string, string>} */
    const parents = {};
    for (const key of keys) {
      const parentCandidates = await linearAll(
        `query($contains:String!, $after:String){ issues(filter:{ description:{ contains:$contains } }, first:100, after:$after){ nodes{ identifier description } pageInfo{ hasNextPage endCursor } } }`,
        { contains: key },
        (x) => x?.issues,
      );
      if (parentCandidates.truncated) throw new Error(`parent search truncated for ${key}`);
      for (const p of parentCandidates.nodes) {
        if (!leadingManifestKeys.has(p.identifier)) continue;
        const memberKeys = membersFrom(p.description ?? "");
        if (memberKeys === null) continue;
        if (memberKeys.includes(key)) parents[p.identifier] = p.description ?? "";
      }
    }
    const releaseIds = new Set();
    for (const key of keys) {
      for (const n of nodes) {
        const manifestKeys = manifestKeysOf.get(n.identifier) ?? [];
        if (manifestKeys.includes(key)) releaseIds.add(n.identifier);
        else if (manifestKeys.some((p) => parents[p] !== undefined)) releaseIds.add(n.identifier);
      }
    }
    const releases = [];
    for (const n of nodes) {
      if (!releaseIds.has(n.identifier)) continue;
      const c = await linearAll(
        `query($id:String!, $after:String){ issue(id:$id){ comments(first:100, after:$after){ nodes{ body } pageInfo{ hasNextPage endCursor } } } }`,
        { id: n.identifier },
        (x) => x?.issue?.comments,
      );
      if (c.truncated) throw new Error(`comments truncated on ${n.identifier}`);
      releases.push({
        identifier: n.identifier,
        project: n.project?.name ?? null,
        stateType: n.state?.type ?? null,
        description: n.description ?? "",
        comments: c.nodes.map((/** @type {any} */ x) => x.body ?? ""),
      });
    }
    blockerProofCache = { fingerprint, releases, parents };
  }
  return { releases: blockerProofCache.releases, mergedKeys, parents: blockerProofCache.parents };
}

/** The ticket named by every MERGED PR into main: this repo's release record. */
export async function mergedKeys() {
  const keys = new Set();
  for (let page = 1; page <= 10; page++) {
    const prs = await gh(`repos/${REPO}/pulls?state=closed&base=main&per_page=100&page=${page}`);
    for (const p of prs) {
      if (!p.merged_at) continue;
      for (const k of keysFromMergedHelpPr(p.head?.ref, p.title)) {
        keys.add(k);
      }
    }
    if (prs.length < 100) return keys;
  }
  throw new Error("the merged-PR list passed 1,000 and was not read to the end");
}

/** A PR's mergeability, polling briefly: GitHub works it out lazily. @param {number} n */
async function readMergeable(n) {
  for (let i = 0; i < 6; i++) {
    const pr = await gh(`repos/${REPO}/pulls/${n}`);
    if (pr.mergeable !== null) return pr;
    await new Promise((r) => setTimeout(r, 5000));
  }
  return gh(`repos/${REPO}/pulls/${n}`);
}

/** Create or update the one sticky hold comment on a PR. @param {any} pr @param {string} reason */
async function hold(pr, reason) {
  log(`  #${pr.number} ${pr.head.ref}: HOLD, ${reason}`);
  if (DRY) return;
  const body = holdCommentBody({ reason, headSha: pr.head.sha, at: new Date().toISOString() });
  const comments = await gh(`repos/${REPO}/issues/${pr.number}/comments?per_page=100`);
  const mine = comments.find((/** @type {any} */ c) => String(c.body ?? "").includes(HOLD_MARKER));
  if (mine) {
    // Rewrite only when the reason or the head changed, so repeated wakes without a new hold reason do not churn the PR.
    if (String(mine.body).split("\n").slice(0, 2).join("\n") === body.split("\n").slice(0, 2).join("\n") && String(mine.body).includes(pr.head.sha)) return;
    await gh(`repos/${REPO}/issues/comments/${mine.id}`, { method: "PATCH", body: { body } });
  } else {
    await gh(`repos/${REPO}/issues/${pr.number}/comments`, { method: "POST", body: { body } });
  }
}

/** @param {string} issueId @param {string} body */
async function comment(issueId, body) {
  const r = await linear(`mutation($id:String!, $b:String!){ commentCreate(input:{ issueId:$id, body:$b }){ success } }`, { id: issueId, b: body });
  if (!r?.commentCreate?.success) throw new Error("commentCreate did not succeed");
}

/**
 * Close the ticket a merged PR names: Done for a help ticket, one comment for anything else.
 * @param {{ prNumber: number, headRef: string, title: string, mergeSha: string }} pr
 */
async function closeTicket({ prNumber, headRef, title, mergeSha }) {
  const key = ticketKeyOf({ headRef, title });
  if (!key) {
    log(`close: #${prNumber} ${headRef} names no ticket, so there is nothing to close`);
    return;
  }
  const d = await linear(
    `query($id:String!){ issue(id:$id){ id identifier team{ key } state{ name type } labels{ nodes{ name } } project{ name } } }`,
    { id: key },
  ).catch((e) => {
    // Linear answers an unknown identifier with an error, not a null issue.
    if (/not found|entity not found/i.test(errText(e))) return null;
    throw e;
  });
  const issue = d?.issue ?? null;
  const decision = closeDecision(issue, headRef);
  log(`close: #${prNumber} -> ${key}: ${decision}${issue ? ` (${issue.state?.name})` : ""}`);
  if (decision === "none" || decision === "skip" || DRY) return;

  const marker = `${CLOSE_MARKER} #${prNumber}`;
  const said = (
    await linearAll(
      `query($id:String!, $after:String){ issue(id:$id){ comments(first:100, after:$after){ nodes{ body } pageInfo{ hasNextPage endCursor } } } }`,
      { id: issue.id },
      (x) => x?.issue?.comments,
    )
  ).nodes.some((c) => String(c?.body ?? "").includes(marker));

  if (decision === "comment") {
    if (!said) await comment(issue.id, notHelpTicketBody({ prNumber, repo: REPO }));
    return;
  }
  const targetState = decision === "smoke" ? SMOKE_STATE : "Done";
  const s = await linear(
    `query($k:String!, $n:String!){ workflowStates(filter:{ team:{ key:{ eq:$k } }, name:{ eq:$n } }){ nodes{ id name team{ key } } } }`,
    { k: issue.team.key, n: targetState },
  );
  const stateId = (s?.workflowStates?.nodes ?? []).find((/** @type {any} */ n) => n?.name === targetState && n?.team?.key === issue.team.key)?.id;
  if (!stateId) throw new Error(`team ${issue.team.key} has no "${targetState}" state`);
  const u = await linear(`mutation($id:String!, $s:String!){ issueUpdate(id:$id, input:{ stateId:$s }){ success } }`, { id: issue.id, s: stateId });
  if (!u?.issueUpdate?.success) throw new Error(`the move to ${targetState} did not succeed on ${key}`);
  log(`close: ${key}: ${issue.state?.name} -> ${targetState}`);
  if (!said) {
    const body =
      decision === "smoke"
        ? smokeCommentBody({ prNumber, mergeSha, repo: REPO })
        : closedCommentBody({ prNumber, mergeSha, repo: REPO });
    await comment(issue.id, body);
  }
}

/** Create or rewrite the one sticky no-ticket notice on a PR. @param {any} pr */
async function noticeNoTicket(pr) {
  const comments = await gh(`repos/${REPO}/issues/${pr.number}/comments?per_page=100`);
  const { action, commentId } = noTicketDecision(comments, pr.head.sha);
  log(`  #${pr.number} ${pr.head.ref}: names no ticket, never merged here; notice ${action}`);
  if (action === "none") return;
  if (DRY) {
    log(`  [dry-run] would ${action} the no-ticket notice on #${pr.number}`);
    return;
  }
  const body = noTicketCommentBody({ headSha: pr.head.sha });
  if (action === "rewrite") await gh(`repos/${REPO}/issues/comments/${commentId}`, { method: "PATCH", body: { body } });
  else await gh(`repos/${REPO}/issues/${pr.number}/comments`, { method: "POST", body: { body } });
}

/** Open PRs into main. */
async function openPrs() {
  return gh(`repos/${REPO}/pulls?state=open&base=main&per_page=100`);
}

/** Open help PRs, each with its checks verdict. @param {any[]} open @returns {Promise<{ pr: any, checks: { ok: boolean, reason: string } }[]>} */
async function judged(open) {
  const candidates = helpCandidates(open, REPO);
  log(`help-merge-gate: ${open.length} open PR(s), ${candidates.length} help PR(s), ${noTicketPrs(open, REPO).length} naming no ticket`);
  const out = [];
  for (const pr of candidates) {
    const runs = await gh(`repos/${REPO}/actions/workflows/${CHECKS_WORKFLOW}/runs?head_sha=${pr.head.sha}&event=pull_request&per_page=20`);
    out.push({ pr, checks: judgeChecks(runs.workflow_runs) });
  }
  return out;
}

async function select() {
  const open = await openPrs();
  const ready = (await judged(open)).filter(({ pr, checks }) => {
    log(`  #${pr.number} ${pr.head.ref}: ${checks.reason}`);
    return checks.ok;
  });
  // A lone no-ticket PR must still wake the sweep, which alone can comment. An unreadable comment
  // list counts as due: the sweep re-reads it, and it never merges a no-ticket PR either way.
  let noticesDue = 0;
  for (const pr of noTicketPrs(open, REPO)) {
    let action;
    try {
      action = noTicketDecision(await gh(`repos/${REPO}/issues/${pr.number}/comments?per_page=100`), pr.head.sha).action;
    } catch (e) {
      action = `unreadable (${errText(e)}), counted as due`;
    }
    log(`  #${pr.number} ${pr.head.ref}: names no ticket; notice ${action}`);
    if (action !== "none") noticesDue++;
  }
  log(`help PRs green: ${ready.length}; no-ticket notices due: ${noticesDue}`);
  const line = `ready=${wakeCount({ ready: ready.length, noticesDue })}\n`;
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, line);
  log(line.trim());
}

async function sweep() {
  const open = await openPrs();
  /** @type {Set<string> | null} */
  let merged = null;
  for (const { pr, checks } of await judged(open)) {
    if (!checks.ok) {
      log(`  #${pr.number} ${pr.head.ref}: not yet, ${checks.reason}`);
      continue;
    }
    const paths = judgePaths(await gh(`repos/${REPO}/pulls/${pr.number}/files?per_page=100`));
    if (!paths.ok) {
      await hold(pr, paths.reason);
      continue;
    }
    const key = ticketKeyOf({ headRef: pr.head.ref, title: pr.title });
    /** @type {{ blockers: any[], truncated: boolean } | null} */
    let blockersRead = null;
    /** @type {{ releases: any[], mergedKeys: Set<string> } | null} */
    let blockerCtx = null;
    if (key) {
      let verdict;
      try {
        blockersRead = await readBlockers(key);
        const needsRelease = blockersRead.blockers.filter((b) => !b.labels.some((/** @type {string} */ n) => n.startsWith("repo:"))).map((b) => b.identifier);
        if (blockersRead.blockers.length && !merged) merged = await mergedKeys();
        blockerCtx = await buildBlockerCtx(needsRelease, merged ?? new Set());
        verdict = judgeBlockers(blockersRead, blockerCtx);
      } catch (e) {
        verdict = { ok: false, reason: `its blockers or releases could not be read (${errText(e)})` };
      }
      if (!verdict.ok) {
        await hold(pr, `${key} has ${verdict.reason}`);
        continue;
      }
    }
    if (key && isLaneBranch(pr.head.ref)) {
      /** @type {string[]} */
      let needsHumanInputChildNames = [];
      try {
        needsHumanInputChildNames = await loadNeedsHumanInputChildNames();
      } catch (e) {
        await hold(pr, `Needs Human Input label group unreadable (${errText(e)})`);
        continue;
      }
      let ticket;
      try {
        ticket = await readTicket(key);
      } catch (e) {
        await hold(pr, `${key} could not be read (${errText(e)})`);
        continue;
      }
      const lane = laneSweepTicketGate(pr.head.ref, ticket, pr.head.sha, {
        needsHumanInputChildNames,
        blockers: blockersRead,
        blockerCtx: blockerCtx ?? undefined,
      });
      if (!lane.ok) {
        await hold(pr, `${key}: ${lane.reason}`);
        continue;
      }
    }
    const m = judgeMergeable(await readMergeable(pr.number));
    if (!m.ok) {
      await hold(pr, m.reason);
      continue;
    }
    if (DRY) {
      log(`  [dry-run] would squash-merge #${pr.number} at ${pr.head.sha} and close ${key ?? "no ticket"}`);
      continue;
    }
    let ghSaid = "";
    try {
      execFileSync("gh", ["pr", "merge", String(pr.number), "-R", REPO, "--squash", "--delete-branch", "--match-head-commit", pr.head.sha], {
        stdio: ["ignore", "pipe", "pipe"],
        encoding: "utf8",
      });
    } catch (e) {
      ghSaid = String(/** @type {any} */ (e)?.stderr ?? errText(e)).trim();
    }
    // The PR's own state is the truth: gh can fail after the merge (the branch delete), and a
    // merged PR must still get its ticket closed.
    const after = await gh(`repos/${REPO}/pulls/${pr.number}`);
    if (!after.merged) {
      console.error(`help-merge-gate: #${pr.number} did NOT merge: ${ghSaid || "gh reported success but the PR is not merged"}`);
      process.exitCode = 1;
      continue;
    }
    log(`  #${pr.number}: MERGED as ${after.merge_commit_sha}${ghSaid ? ` (gh also said: ${ghSaid})` : ""}`);
    try {
      await closeTicket({ prNumber: pr.number, headRef: pr.head.ref, title: pr.title, mergeSha: after.merge_commit_sha });
    } catch (e) {
      console.error(`help-merge-gate: #${pr.number} MERGED as ${after.merge_commit_sha}, but closing its ticket FAILED: ${errText(e)}`);
      process.exitCode = 1;
    }
  }
  // After the merges, so a notice that fails can never stop or delay one.
  for (const pr of noTicketPrs(open, REPO)) {
    try {
      await noticeNoTicket(pr);
    } catch (e) {
      console.error(`help-merge-gate: #${pr.number} no-ticket notice FAILED: ${errText(e)}`);
      process.exitCode = 1;
    }
  }
  await stall();
  await sweepCloseBackstop();
}

/** Recently merged lane PRs whose ticket close was missed (hand merge, blocked `pull_request_target`, etc.). */
const SWEEP_CLOSE_BACKSTOP_DAYS = 14;

async function sweepCloseBackstop() {
  const cutoff = Date.now() - SWEEP_CLOSE_BACKSTOP_DAYS * 24 * 60 * 60 * 1000;
  log(`help-merge-gate: sweep close backstop (lane PRs merged since ${new Date(cutoff).toISOString()})`);
  for (let page = 1; page <= 5; page++) {
    const prs = await gh(`repos/${REPO}/pulls?state=closed&base=main&per_page=100&page=${page}&sort=updated&direction=desc`);
    let sawOlder = false;
    for (const p of prs) {
      if (!p.merged_at) continue;
      if (Date.parse(p.merged_at) < cutoff) {
        sawOlder = true;
        continue;
      }
      if (!isLaneBranch(p.head?.ref)) continue;
      const key = ticketKeyOf({ headRef: p.head.ref, title: p.title });
      if (!key) continue;
      let ticket;
      try {
        ticket = await readTicket(key);
      } catch (e) {
        console.error(`help-merge-gate backstop: ${key} unreadable (${errText(e)})`);
        process.exitCode = 1;
        continue;
      }
      const decision = closeDecision(ticket, p.head.ref);
      if (decision === "none" || decision === "skip") continue;
      log(`  backstop #${p.number} ${key}: ticket still open (${ticket?.state?.name ?? "?"}) -> close`);
      try {
        await closeTicket({
          prNumber: p.number,
          headRef: p.head.ref,
          title: p.title,
          mergeSha: p.merge_commit_sha ?? "",
        });
      } catch (e) {
        console.error(`help-merge-gate backstop: #${p.number} ${key} FAILED: ${errText(e)}`);
        process.exitCode = 1;
      }
    }
    if (prs.length < 100 || sawOlder) return;
  }
}

/** `push` to main: close ticket(s) for PR(s) associated with the merge commit (WR-68160). */
async function closePush() {
  const sha = String(process.env.PUSH_SHA ?? process.env.GITHUB_SHA ?? "");
  if (!FULL_SHA.test(sha)) {
    console.error("help-merge-gate close-push: missing merge commit SHA");
    process.exitCode = 1;
    return;
  }
  const res = await fetch(`https://api.github.com/repos/${REPO}/commits/${sha}/pulls`, {
    headers: {
      Authorization: `Bearer ${process.env.GH_TOKEN}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  const text = await res.text();
  const pulls = text ? JSON.parse(text) : [];
  if (!res.ok) throw new Error(`GitHub GET commits/${sha}/pulls -> ${res.status}: ${JSON.parse(text)?.message ?? text.slice(0, 200)}`);
  if (!Array.isArray(pulls) || pulls.length === 0) {
    log(`close-push: no PR linked to ${sha.slice(0, 8)}, nothing to close`);
    return;
  }
  for (const p of pulls) {
    if (!p.merged_at) continue;
    await closeTicket({
      prNumber: p.number,
      headRef: p.head?.ref ?? "",
      title: p.title ?? "",
      mergeSha: p.merge_commit_sha ?? sha,
    });
  }
}

/** Path-hold stall scan for lane PRs (WR-48828). */
async function stall() {
  let needsHumanInputChildNames;
  try {
    needsHumanInputChildNames = await loadNeedsHumanInputChildNames();
  } catch (e) {
    console.error(`help-merge-gate stall: Needs Human Input labels unreadable (${errText(e)})`);
    process.exitCode = 1;
    return;
  }
  const open = await openPrs();
  let merged = null;
  for (const { pr, checks } of await judged(open)) {
    if (!isLaneBranch(pr.head.ref)) continue;
    const key = ticketKeyOf({ headRef: pr.head.ref, title: pr.title });
    if (!key) continue;
    const files = await gh(`repos/${REPO}/pulls/${pr.number}/files?per_page=100`);
    const paths = judgePaths(files);
    if (paths.ok) continue;
    const vetoed = vetoedPaths(files);
    let liveBlocker = true;
    /** @type {{ blockers: any[], truncated: boolean } | null} */
    let blockersRead = null;
    /** @type {{ releases: any[], mergedKeys: Set<string> } | null} */
    let blockerCtx = null;
    try {
      blockersRead = await readBlockers(key);
      const needsRelease = blockersRead.blockers.filter((b) => !b.labels.some((/** @type {string} */ n) => n.startsWith("repo:"))).map((b) => b.identifier);
      if (blockersRead.blockers.length && !merged) merged = await mergedKeys();
      blockerCtx = await buildBlockerCtx(needsRelease, merged ?? new Set());
      liveBlocker = !judgeBlockers(blockersRead, blockerCtx).ok;
    } catch (e) {
      log(`  stall #${pr.number} ${key}: blockers unreadable (${errText(e)}), skip`);
      continue;
    }
    let ticket;
    try {
      ticket = await readTicket(key);
    } catch (e) {
      log(`  stall #${pr.number} ${key}: ticket unreadable (${errText(e)}), skip`);
      continue;
    }
    const elig = pathStallEligible({
      ticket,
      headSha: pr.head.sha,
      pathsVeto: true,
      checksOk: checks.ok,
      liveBlocker,
      nowMs: Date.now(),
      needsHumanInputChildNames,
      blockers: blockersRead,
      blockerCtx: blockerCtx ?? undefined,
    });
    if (!elig.eligible) {
      log(`  stall #${pr.number} ${key}: not yet (${elig.reason})`);
      continue;
    }
    const already = (ticket.comments?.nodes ?? []).some((/** @type {any} */ c) => String(c?.body ?? "").includes(PATH_STALL_MARKER));
    if (already) continue;
    const url = pr.html_url ?? `https://github.com/${REPO}/pull/${pr.number}`;
    const body = pathStallCommentBody({
      prNumber: pr.number,
      headRef: pr.head.ref,
      url,
      ageH: elig.ageH ?? STALL_ALARM_HOURS,
      vetoed,
    });
    if (DRY) {
      log(`  [dry-run] path stall alarm on ${key} for #${pr.number}`);
      continue;
    }
    const d = await linear(`query($id:String!){ issue(id:$id){ id labels{ nodes{ id name } } } }`, { id: key });
    const issueId = d?.issue?.id;
    if (!issueId) throw new Error(`${key}: issue not found for path stall`);
    await comment(issueId, body);
    const names = (d.issue.labels?.nodes ?? []).map((/** @type {any} */ n) => n?.name);
    if (!names.includes(FLAT_NEEDS_HUMAN_INPUT_LABEL)) {
      const label = await linear(
        `query($name:String!){ issueLabels(filter:{ name:{ eq:$name } }){ nodes{ id } } }`,
        { name: FLAT_NEEDS_HUMAN_INPUT_LABEL },
      );
      const labelId = label?.issueLabels?.nodes?.[0]?.id;
      if (!labelId) throw new Error(`flat label ${FLAT_NEEDS_HUMAN_INPUT_LABEL} not found`);
      const labelIds = (d.issue.labels?.nodes ?? []).map((/** @type {any} */ n) => n.id);
      if (!labelIds.includes(labelId)) labelIds.push(labelId);
      const u = await linear(
        `mutation($id:String!, $labelIds:[String!]!){ issueUpdate(id:$id, input:{ labelIds:$labelIds }){ success } }`,
        { id: issueId, labelIds },
      );
      if (!u?.issueUpdate?.success) throw new Error(`could not add ${FLAT_NEEDS_HUMAN_INPUT_LABEL} on ${key}`);
    }
    log(`  stall #${pr.number} ${key}: path-hold alarm posted, needs-human-input stamped`);
  }
}

/** @type {Record<string, { needs: string[], run: () => Promise<void> }>} */
const MODES = {
  select: { needs: ["GH_TOKEN"], run: select },
  sweep: { needs: ["GH_TOKEN", "LINEAR_API_KEY"], run: sweep },
  stall: { needs: ["GH_TOKEN", "LINEAR_API_KEY"], run: stall },
  close: {
    needs: ["LINEAR_API_KEY"],
    run: () =>
      closeTicket({
        prNumber: Number(process.env.PR_NUMBER),
        headRef: String(process.env.PR_HEAD_REF ?? ""),
        title: String(process.env.PR_TITLE ?? ""),
        mergeSha: String(process.env.PR_MERGE_SHA ?? ""),
      }),
  },
  "close-push": { needs: ["GH_TOKEN", "LINEAR_API_KEY"], run: closePush },
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const mode = MODES[process.argv[2] ?? ""];
  if (!mode) {
    console.error("usage: help-merge-gate.mjs select | sweep | stall | close | close-push");
    process.exitCode = 1;
  } else {
    // Names only, never values.
    const missing = ["GITHUB_REPOSITORY", ...mode.needs].filter((k) => !process.env[k]);
    if (missing.length) {
      console.error(`help-merge-gate ${process.argv[2]}: missing ${missing.join(", ")}; nothing merged or closed`);
      process.exitCode = 1;
    } else {
      mode.run().catch((e) => {
        console.error(`help-merge-gate ${process.argv[2]} FAILED: ${errText(e)}`);
        process.exitCode = 1;
      });
    }
  }
}
