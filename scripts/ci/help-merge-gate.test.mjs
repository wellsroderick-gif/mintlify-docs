// WR-9862 — help merge gate decisions. Run with: node --test scripts/ci/help-merge-gate.test.mjs
// Every "holds" case sits beside a green one, so a fixture that silently arrives clean cannot pass
// for the wrong reason.
import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";

import {
  CLOSE_MARKER,
  FLAT_NEEDS_HUMAN_INPUT_LABEL,
  HOLD_MARKER,
  NEEDS_HUMAN_INPUT_STATUS_NAMES,
  NO_TICKET_MARKER,
  PASS_LABEL,
  WAITING_ON_FIX_LABEL,
  REVIEW_MARKER,
  SMOKE_STATE,
  blockerSpent,
  closeDecision,
  closedCommentBody,
  helpCandidates,
  holdCommentBody,
  isLaneBranch,
  keysFromMergedHelpPr,
  judgeBlockers,
  judgeChecks,
  judgeLaneTicket,
  mergeBlockingNhiHolds,
  judgeMergeable,
  judgePaths,
  keyFromBranch,
  laneSweepTicketGate,
  newestReviewedSha,
  PATH_STALL_MARKER,
  STALL_ALARM_HOURS,
  adminMergeCommandLine,
  adminRequiredHandMergeText,
  pathStallCommentBody,
  pathStallEligible,
  reviewPassVerdictAt,
  vetoedPaths,
  noTicketCommentBody,
  noTicketDecision,
  noTicketPrs,
  notHelpTicketBody,
  smokeCommentBody,
  ticketKeyOf,
  wakeCount,
} from "./help-merge-gate.mjs";
import { evaluateHandMergeCheck } from "./help-hand-merge.mjs";
import { manifestFrom, proofFromReleases } from "./release-proof-core.mjs";

const REPO = "wellsroderick-gif/mintlify-docs";
const read = (/** @type {string} */ rel) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");

describe("which ticket a PR names", () => {
  it("the branch key, whatever the one-segment prefix", () => {
    assert.equal(keyFromBranch("mintlify-mcp/wr-8357-changelog-event-invitations"), "WR-8357");
    assert.equal(keyFromBranch("admin-mcp/wr-5483-help-content-accuracy-8436808"), "WR-5483");
    assert.equal(keyFromBranch("claude/WR-5808-help-center-corpus-integrity"), "WR-5808");
    assert.equal(keyFromBranch("claude/wr-9862"), "WR-9862");
  });
  it("no key in the branch is null, and a key that is not the leading slug token is not one", () => {
    assert.equal(keyFromBranch("mintlify-mcp/whatsnew-body-fix-a0393cc"), null);
    assert.equal(keyFromBranch("mintlify-mcp/fix-wr-5438-flag"), null);
    assert.equal(keyFromBranch("mintlify-mcp/wr-12x"), null);
    assert.equal(keyFromBranch(undefined), null);
  });
  it("the branch wins over the title", () => {
    assert.equal(ticketKeyOf({ headRef: "mintlify-mcp/wr-5608-heading-casing-fix", title: "Heading casing (WR-3093)" }), "WR-5608");
  });
  it("a keyless branch uses shared title grammar: one leading key, not passing mentions", () => {
    assert.equal(
      ticketKeyOf({ headRef: "mintlify-mcp/fix-life-buoy-icon", title: "Fix Contact Us card icon (WR-5438)" }),
      null,
    );
    assert.equal(ticketKeyOf({ headRef: "mintlify-mcp/fix", title: "fix: thing (WR-1)" }), null);
    assert.equal(ticketKeyOf({ headRef: "mintlify-mcp/fix", title: "WR-1: x (prep for WR-2)" }), "WR-1");
  });
  it("batch-leading titles without a ticket branch stay ambiguous for single-ticket close", () => {
    assert.equal(ticketKeyOf({ headRef: "mintlify-mcp/settings", title: "WR-46710, WR-46711: batch" }), null);
    assert.equal(ticketKeyOf({ headRef: "mintlify-mcp/settings", title: "Billing sweep (WR-3628, WR-3665)" }), null);
    assert.equal(ticketKeyOf({ headRef: "mintlify-mcp/settings", title: "Billing sweep" }), null);
  });
  it("WR-47684-SMK-3: lane branch still wins; titleStrongKeys sole key when no branch", () => {
    assert.equal(ticketKeyOf({ headRef: "cursor/wr-47684-slug", title: "WR-9999: ignored" }), "WR-47684");
    assert.equal(ticketKeyOf({ headRef: "mintlify-mcp/update", title: "WR-5438: Fix icon" }), "WR-5438");
  });
});

describe("keysFromMergedHelpPr (WR-47608 S3 / release-proof merged set)", () => {
  it("WR47684-SMK-2: batch title without ticket branch adds both keys", () => {
    const keys = keysFromMergedHelpPr("mintlify-mcp/update", "WR-46710, WR-46711: batch");
    assert.deepEqual([...keys].sort(), ["WR-46710", "WR-46711"]);
  });
  it("WR47684-SMK-2: passing mention in title does not add a second merged key", () => {
    const keys = keysFromMergedHelpPr("mintlify-mcp/wr-1-x", "WR-1: x (prep for WR-2)");
    assert.deepEqual([...keys].sort(), ["WR-1"]);
  });
  it("branch and title batch union (parity with command-admin keysFromMergedPr)", () => {
    const keys = keysFromMergedHelpPr("mintlify-mcp/wr-46710-batch", "WR-46710, WR-46711: batch");
    assert.deepEqual([...keys].sort(), ["WR-46710", "WR-46711"]);
  });
});

describe("which PRs the gate considers", () => {
  const pr = (/** @type {any} */ over) => ({
    number: 10,
    state: "open",
    draft: false,
    base: { ref: "main" },
    head: { ref: "mintlify-mcp/wr-1-x", repo: { full_name: REPO }, sha: "abc" },
    ...over,
  });
  it("an open, ready help PR from this repo into main is a candidate", () => {
    assert.deepEqual(helpCandidates([pr({})], REPO).map((p) => p.number), [10]);
    assert.deepEqual(helpCandidates([pr({ head: { ref: "admin-mcp/wr-2-y", repo: { full_name: REPO } } })], REPO).length, 1);
  });
  it("a draft, a fork, another base and a closed PR are not", () => {
    assert.equal(helpCandidates([pr({ draft: true })], REPO).length, 0);
    assert.equal(helpCandidates([pr({ head: { ref: "mintlify-mcp/wr-1-x", repo: { full_name: "someone/fork" } } })], REPO).length, 0);
    assert.equal(helpCandidates([pr({ head: { ref: "mintlify-mcp/wr-1-x", repo: null } })], REPO).length, 0);
    assert.equal(helpCandidates([pr({ base: { ref: "develop" } })], REPO).length, 0);
    assert.equal(helpCandidates([pr({ state: "closed" })], REPO).length, 0);
  });
  // WR-26613: any one-segment prefix whose branch names a ticket, not just the two MCP prefixes.
  it("a Mintlify editor branch that names a ticket is a candidate", () => {
    assert.deepEqual(helpCandidates([pr({ head: { ref: "roderick/wr-123-x", repo: { full_name: REPO } } })], REPO).map((p) => p.number), [10]);
  });
  it("an MCP branch that names a ticket is still a candidate", () => {
    assert.deepEqual(helpCandidates([pr({ head: { ref: "mintlify-mcp/wr-123-x", repo: { full_name: REPO } } })], REPO).map((p) => p.number), [10]);
  });
  it("a claude/ branch that names a ticket is now a candidate (decided widening; the path veto still applies)", () => {
    assert.deepEqual(helpCandidates([pr({ head: { ref: "claude/wr-9862-help-merge-gate", repo: { full_name: REPO } } })], REPO).map((p) => p.number), [10]);
  });
  it("a branch that names no ticket is not, whatever its title says", () => {
    assert.equal(helpCandidates([pr({ head: { ref: "roderick/update-c0e24c", repo: { full_name: REPO } }, title: "WR-123 Update" })], REPO).length, 0);
    assert.equal(helpCandidates([pr({ head: { ref: "mintlify-mcp/whatsnew-body-fix-a0393cc", repo: { full_name: REPO } } })], REPO).length, 0);
  });
  it("a draft or a fork on a ticket branch is not", () => {
    assert.equal(helpCandidates([pr({ draft: true, head: { ref: "roderick/wr-123-x", repo: { full_name: REPO } } })], REPO).length, 0);
    assert.equal(helpCandidates([pr({ head: { ref: "roderick/wr-123-x", repo: { full_name: "someone/fork" } } })], REPO).length, 0);
  });
  it("candidates come oldest first", () => {
    assert.deepEqual(helpCandidates([pr({ number: 12 }), pr({ number: 11 })], REPO).map((p) => p.number), [11, 12]);
  });
});

describe("the no-ticket notice (WR-26613)", () => {
  const pr = (/** @type {any} */ over) => ({
    number: 20,
    state: "open",
    draft: false,
    base: { ref: "main" },
    head: { ref: "roderick/update-c0e24c", repo: { full_name: REPO }, sha: "new111" },
    ...over,
  });
  it("an open, ready, same-repo PR whose branch names no ticket gets one; a ticket branch does not", () => {
    assert.deepEqual(noTicketPrs([pr({}), pr({ number: 21, head: { ref: "roderick/wr-123-x", repo: { full_name: REPO } } })], REPO).map((p) => p.number), [20]);
  });
  it("a draft, a fork, another base or a closed PR gets none", () => {
    assert.equal(noTicketPrs([pr({ draft: true })], REPO).length, 0);
    assert.equal(noTicketPrs([pr({ head: { ref: "roderick/update-c0e24c", repo: { full_name: "someone/fork" } } })], REPO).length, 0);
    assert.equal(noTicketPrs([pr({ base: { ref: "develop" } })], REPO).length, 0);
    assert.equal(noTicketPrs([pr({ state: "closed" })], REPO).length, 0);
  });
  it("no notice yet: post one", () => {
    assert.deepEqual(noTicketDecision([], "new111"), { action: "post", commentId: null });
    assert.equal(noTicketDecision([{ id: 1, body: `${HOLD_MARKER}\nholding` }], "new111").action, "post");
  });
  it("a notice naming the current head: nothing to do", () => {
    assert.equal(noTicketDecision([{ id: 5, body: noTicketCommentBody({ headSha: "new111" }) }], "new111").action, "none");
  });
  it("a notice naming an old head: rewrite that comment", () => {
    assert.deepEqual(noTicketDecision([{ id: 5, body: noTicketCommentBody({ headSha: "old000" }) }], "new111"), { action: "rewrite", commentId: 5 });
  });
  it("the notice leads with its own marker, names the head, and says it merges by hand", () => {
    const b = noTicketCommentBody({ headSha: "new111" });
    assert.equal(b.split("\n")[0], NO_TICKET_MARKER);
    assert.notEqual(NO_TICKET_MARKER, HOLD_MARKER);
    assert.match(b, /new111/);
    assert.match(b, /names no ticket/);
    assert.match(b, /by hand/);
    assert.match(b, /WR-####/);
  });
  it("select's count wakes the sweep for a lone no-ticket PR needing a notice", () => {
    assert.equal(wakeCount({ ready: 0, noticesDue: 1 }), 1);
    assert.equal(wakeCount({ ready: 2, noticesDue: 1 }), 3);
    assert.equal(wakeCount({ ready: 0, noticesDue: 0 }), 0);
  });
});

describe("path veto", () => {
  it("content-only PRs pass", () => {
    assert.equal(judgePaths([{ filename: "guides/events.mdx" }, { filename: "docs.json" }]).ok, true);
  });
  it("a workflow edit, a script edit, or a rename out of either holds", () => {
    assert.equal(judgePaths([{ filename: "guides/events.mdx" }, { filename: ".github/workflows/auto-merge-help-prs.yml" }]).ok, false);
    assert.equal(judgePaths([{ filename: "scripts/ci/help-merge-gate.mjs" }]).ok, false);
    assert.equal(judgePaths([{ filename: "guides/x.mjs", previous_filename: "scripts/ci/help-merge-gate.mjs" }]).ok, false);
  });
  it("vetoedPaths lists every vetoed path", () => {
    assert.deepEqual(vetoedPaths([{ filename: "guides/x.mdx" }, { filename: "scripts/ci/a.mjs" }]), ["scripts/ci/a.mjs"]);
  });
});

describe("Help PR checks on the head", () => {
  const run = (/** @type {any} */ over) => ({ id: 1, created_at: "2026-09-24T10:00:00Z", status: "completed", conclusion: "success", ...over });
  it("the newest run green passes", () => {
    assert.equal(judgeChecks([run({})]).ok, true);
    assert.equal(judgeChecks([run({ conclusion: "failure" }), run({ id: 2, created_at: "2026-09-24T11:00:00Z" })]).ok, true);
  });
  it("no run, a newest run still going, or a newest run red holds", () => {
    assert.equal(judgeChecks([]).ok, false);
    assert.equal(judgeChecks([run({}), run({ id: 2, created_at: "2026-09-24T11:00:00Z", status: "in_progress", conclusion: null })]).ok, false);
    assert.equal(judgeChecks([run({}), run({ id: 2, created_at: "2026-09-24T11:00:00Z", conclusion: "failure" })]).ok, false);
    assert.equal(judgeChecks([run({ conclusion: "cancelled" })]).ok, false);
  });
});

describe("mergeability", () => {
  it("REST booleans and gh CLI mergeable enums (WR-68160)", () => {
    assert.equal(judgeMergeable({ mergeable: true }).ok, true);
    assert.equal(judgeMergeable({ mergeable: false }).ok, false);
    assert.equal(judgeMergeable({ mergeable: "MERGEABLE" }).ok, true);
    assert.equal(judgeMergeable({ mergeable: "CONFLICTING" }).ok, false);
    assert.equal(judgeMergeable({ mergeable: "UNKNOWN" }).ok, false);
    assert.equal(judgeMergeable({ mergeable: null }).ok, false);
    assert.equal(judgeMergeable(null).ok, false);
  });
  it("mergeable_state dirty is not clean", () => {
    assert.equal(judgeMergeable({ mergeable: null, mergeable_state: "dirty" }).ok, false);
    assert.match(judgeMergeable({ mergeable: null, mergeable_state: "dirty" }).reason, /does not merge cleanly/);
  });
});

describe("blockers — spent by release proof, never by state", () => {
  const fx = JSON.parse(read("./release-proof-cases.json"));
  const ctx = { releases: [fx.release], mergedKeys: new Set(["WR-900"]) };

  for (const c of fx.cases) {
    it(`shared fixture: ${c.name}`, () => {
      assert.equal(proofFromReleases(c.key, [{ ...fx.release, ...c.mutate }]).proven, c.proven);
    });
  }
  const mfx = fx.memberCases;
  if (mfx) {
    for (const c of mfx.cases) {
      it(`member fixture: ${c.name}`, () => {
        const release = { ...mfx.release, ...(c.mutate ?? {}) };
        const parents = { ...mfx.parents, ...(c.parentsMutate ?? {}) };
        const p = proofFromReleases(c.key, [release], parents);
        assert.equal(p.proven, c.proven);
        if (c.reason) assert.equal(p.reason, c.reason);
      });
    }
  }
  it("a WR-Games blocker shipped in a verified release is spent", () => {
    assert.equal(blockerSpent({ identifier: "WR-7165", stateType: "completed", labels: ["Improvement"] }, ctx).spent, true);
  });
  it("a WR-Games batch member is spent through parents map (WR-47003)", () => {
    const memberCtx = {
      releases: [mfx.release],
      mergedKeys: new Set(),
      parents: mfx.parents,
    };
    assert.equal(
      blockerSpent({ identifier: "WR-39898", stateType: "completed", labels: [] }, memberCtx).spent,
      true,
    );
  });
  it("a WR-Games blocker that is Done but in no verified release is NOT spent", () => {
    assert.equal(blockerSpent({ identifier: "WR-5000", stateType: "completed", labels: [] }, ctx).spent, false);
  });
  it("a Done WR-Games blocker with auto-merged is spent as develop-shipped without release proof", () => {
    const emptyCtx = { releases: [], mergedKeys: new Set() };
    const spent = blockerSpent(
      { identifier: "WR-48829", stateType: "completed", labels: ["verify-blocked", "auto-merged"] },
      emptyCtx,
    );
    assert.equal(spent.spent, true);
    assert.match(spent.reason, /develop-shipped.*auto-merged/i);
    const notSpent = blockerSpent({ identifier: "WR-48829", stateType: "completed", labels: ["verify-blocked"] }, emptyCtx);
    assert.equal(notSpent.spent, false);
    assert.match(notSpent.reason, /not in a verified WR-Games release/);
  });
  it("WR-91427-SMK-2: Done WR-Games blocker with commander-release-step is spent without release proof", () => {
    const emptyCtx = { releases: [], mergedKeys: new Set() };
    const spent = blockerSpent(
      { identifier: "WR-56934", stateType: "completed", labels: ["commander-release-step"] },
      emptyCtx,
    );
    assert.equal(spent.spent, true);
    assert.match(spent.reason, /commander-release-step label/);
    const notSpent = blockerSpent({ identifier: "WR-56934", stateType: "completed", labels: [] }, emptyCtx);
    assert.equal(notSpent.spent, false);
    assert.match(notSpent.reason, /not in a verified WR-Games release/);
  });
  it("completed without auto-merged, commander-release-step, or manifest proof stays not spent", () => {
    const emptyCtx = { releases: [], mergedKeys: new Set() };
    const r = blockerSpent({ identifier: "WR-5000", stateType: "completed", labels: ["Improvement"] }, emptyCtx);
    assert.equal(r.spent, false);
    assert.match(r.reason, /not in a verified WR-Games release/);
  });
  it("a CANCELED WR-Games blocker is NOT spent", () => {
    assert.equal(blockerSpent({ identifier: "WR-5000", stateType: "canceled", labels: [] }, ctx).spent, false);
  });
  it("a repo:mintlify-docs blocker is spent only when Done AND merged here", () => {
    assert.equal(blockerSpent({ identifier: "WR-900", stateType: "completed", labels: ["repo:mintlify-docs"] }, ctx).spent, true);
    assert.equal(blockerSpent({ identifier: "WR-900", stateType: "started", labels: ["repo:mintlify-docs"] }, ctx).spent, false);
    assert.equal(blockerSpent({ identifier: "WR-901", stateType: "completed", labels: ["repo:mintlify-docs"] }, ctx).spent, false);
    assert.equal(blockerSpent({ identifier: "WR-900", stateType: "canceled", labels: ["repo:mintlify-docs"] }, ctx).spent, false);
  });
  it("another repo's label, or an unreadable blocker, is NOT spent", () => {
    assert.equal(blockerSpent({ identifier: "WR-900", stateType: "completed", labels: ["repo:command-admin"] }, ctx).spent, false);
    assert.equal(blockerSpent({ identifier: "WR-900", stateType: "completed", labels: ["repo:mintlify-docs", "repo:command-admin"] }, ctx).spent, false);
    assert.equal(blockerSpent({ identifier: "WR-7165" }, ctx).spent, false);
    assert.equal(blockerSpent({}, ctx).spent, false);
  });
  it("the list: no blocker passes; unreadable, truncated or one live blocker holds", () => {
    assert.equal(judgeBlockers({ blockers: [], truncated: false }, ctx).ok, true);
    assert.equal(judgeBlockers({ blockers: [{ identifier: "WR-7165", stateType: "completed", labels: [] }], truncated: false }, ctx).ok, true);
    assert.equal(judgeBlockers(null, ctx).ok, false);
    assert.equal(judgeBlockers({ blockers: [], truncated: true }, ctx).ok, false);
    const mixed = judgeBlockers(
      { blockers: [{ identifier: "WR-7165", stateType: "completed", labels: [] }, { identifier: "WR-5000", stateType: "started", labels: [] }], truncated: false },
      ctx,
    );
    assert.equal(mixed.ok, false);
    assert.match(mixed.reason, /WR-5000/);
    assert.doesNotMatch(mixed.reason, /WR-7165/);
  });
});

describe("lane branch detection (WR-35114)", () => {
  it("cursor/wr-<n>- is a lane branch", () => {
    assert.equal(isLaneBranch("cursor/wr-35114-help-merge-gate"), true);
    assert.equal(keyFromBranch("cursor/wr-35114-x"), "WR-35114");
  });
  it("writer and MCP branches are not lane branches", () => {
    assert.equal(isLaneBranch("mintlify-mcp/wr-8357-changelog"), false);
    assert.equal(isLaneBranch("roderick/wr-123-x"), false);
  });
});

const HEAD = "a".repeat(40);
const nhiOpts = { needsHumanInputChildNames: [...NEEDS_HUMAN_INPUT_STATUS_NAMES] };
const laneTicket = (/** @type {any} */ over) => ({
  state: { type: "started", name: "In Progress" },
  labels: { nodes: [{ name: "repo:mintlify-docs" }] },
  comments: { nodes: [] },
  ...over,
});

describe("lane ticket merge gate (WR-35114)", () => {
  it("a writer branch skips the lane ticket gate", () => {
    assert.equal(laneSweepTicketGate("mintlify-mcp/wr-1-x", null, HEAD, nhiOpts).ok, true);
  });
  it("a lane branch without review-pass holds", () => {
    assert.equal(judgeLaneTicket(laneTicket(), HEAD, nhiOpts).ok, false);
    assert.match(judgeLaneTicket(laneTicket(), HEAD, nhiOpts).reason, /review-pass/);
  });
  it("review-pass with a stale Reviewed-SHA holds", () => {
    const old = "b".repeat(40);
    const t = laneTicket({
      labels: { nodes: [{ name: "repo:mintlify-docs" }, { name: PASS_LABEL }] },
      comments: {
        nodes: [
          {
            createdAt: "2026-11-10T00:00:00Z",
            body: `${REVIEW_MARKER}\nReviewed-SHA: ${old}`,
          },
        ],
      },
    });
    assert.equal(judgeLaneTicket(t, HEAD, nhiOpts).ok, false);
    assert.match(judgeLaneTicket(t, HEAD, nhiOpts).reason, /head is/);
  });
  it("review-pass with a matching Reviewed-SHA passes", () => {
    const t = laneTicket({
      labels: { nodes: [{ name: "repo:mintlify-docs" }, { name: PASS_LABEL }] },
      comments: {
        nodes: [{ createdAt: "2026-11-10T00:00:00Z", body: `${REVIEW_MARKER}\nReviewed-SHA: ${HEAD}` }],
      },
    });
    assert.equal(judgeLaneTicket(t, HEAD, nhiOpts).ok, true);
    assert.equal(newestReviewedSha(t.comments.nodes), HEAD);
  });
});

describe("spent-wait NHI carve-out (WR-59877-S1)", () => {
  const fx = JSON.parse(read("./release-proof-cases.json"));
  const blockerCtx = { releases: [fx.release], mergedKeys: new Set() };
  const spentGamesBlocker = {
    blockers: [{ identifier: "WR-7165", stateType: "completed", labels: [] }],
    truncated: false,
  };
  const liveGamesBlocker = {
    blockers: [{ identifier: "WR-5000", stateType: "started", labels: [] }],
    truncated: false,
  };
  const passLabels = (/** @type {string[]} */ extra) => ({
    nodes: [{ name: "repo:mintlify-docs" }, { name: PASS_LABEL }, ...extra.map((name) => ({ name }))],
  });
  const passComments = {
    nodes: [{ createdAt: "2026-11-10T00:00:00Z", body: `${REVIEW_MARKER}\nReviewed-SHA: ${HEAD}` }],
  };
  const laneOpts = (/** @type {{ blockers?: any, blockerCtx?: any }} */ over) => ({
    ...nhiOpts,
    ...over,
  });

  it("waiting-on-fix with every blocker spent bypasses flat NHI and waiting-on-fix", () => {
    const t = laneTicket({
      labels: passLabels([FLAT_NEEDS_HUMAN_INPUT_LABEL, WAITING_ON_FIX_LABEL]),
      comments: passComments,
    });
    assert.equal(judgeLaneTicket(t, HEAD, laneOpts({ blockers: spentGamesBlocker, blockerCtx })).ok, true);
  });

  it("waiting-on-fix with a live blocker still holds", () => {
    const t = laneTicket({
      labels: passLabels([FLAT_NEEDS_HUMAN_INPUT_LABEL, WAITING_ON_FIX_LABEL]),
      comments: passComments,
    });
    const r = judgeLaneTicket(t, HEAD, laneOpts({ blockers: liveGamesBlocker, blockerCtx }));
    assert.equal(r.ok, false);
    assert.match(r.reason, /waiting-on-fix|needs-human-input/);
  });

  it("waiting-on-fix with spent blockers but unanswered still holds", () => {
    const t = laneTicket({
      labels: passLabels([FLAT_NEEDS_HUMAN_INPUT_LABEL, WAITING_ON_FIX_LABEL, "unanswered"]),
      comments: passComments,
    });
    const r = judgeLaneTicket(t, HEAD, laneOpts({ blockers: spentGamesBlocker, blockerCtx }));
    assert.equal(r.ok, false);
    assert.match(r.reason, /unanswered/);
    assert.doesNotMatch(r.reason, /waiting-on-fix/);
  });

  it("waiting-on-fix without blockers supplied fails closed", () => {
    const t = laneTicket({
      labels: passLabels([WAITING_ON_FIX_LABEL]),
      comments: passComments,
    });
    const r = judgeLaneTicket(t, HEAD, nhiOpts);
    assert.equal(r.ok, false);
    assert.match(r.reason, /blockers not supplied/);
  });

  it("mergeBlockingNhiHolds keeps unreadable blockers blocking", () => {
    const names = [FLAT_NEEDS_HUMAN_INPUT_LABEL, WAITING_ON_FIX_LABEL];
    const r = mergeBlockingNhiHolds(names, [...NEEDS_HUMAN_INPUT_STATUS_NAMES], null, blockerCtx);
    assert.equal(r.ok, true);
    assert.deepEqual(r.holds, names);
  });
});

describe("path-hold stall (WR-48828)", () => {
  const HEAD = "a".repeat(40);
  const now = Date.parse("2026-11-30T12:00:00Z");
  const oldVerdictAt = new Date(now - (STALL_ALARM_HOURS + 2) * 60 * 60 * 1000).toISOString();
  const passComment = {
    createdAt: oldVerdictAt,
    body: `${REVIEW_MARKER}\n**Review (command-admin):** pass\nReviewed-SHA: ${HEAD}`,
  };
  const readyTicket = laneTicket({
    labels: { nodes: [{ name: "repo:mintlify-docs" }, { name: PASS_LABEL }] },
    comments: { nodes: [passComment] },
  });

  it("reviewPassVerdictAt reads the newest pass verdict time", () => {
    assert.equal(reviewPassVerdictAt([passComment]), Date.parse(oldVerdictAt));
    assert.equal(reviewPassVerdictAt([{ ...passComment, body: `${REVIEW_MARKER}\n**Review (command-admin):** blocked\nReviewed-SHA: ${HEAD}` }]), null);
  });

  it("eligible at ≥24h with path veto, checks green, lane ticket ok, no blocker", () => {
    const r = pathStallEligible({
      ticket: readyTicket,
      headSha: HEAD,
      pathsVeto: true,
      checksOk: true,
      liveBlocker: false,
      nowMs: now,
      needsHumanInputChildNames: [...NEEDS_HUMAN_INPUT_STATUS_NAMES],
    });
    assert.equal(r.eligible, true);
    const body = pathStallCommentBody({ prNumber: 9, headRef: "cursor/wr-48828-x", url: "https://example/pr/9", ageH: 26, vetoed: ["scripts/ci/x.mjs"] });
    assert.match(body, new RegExp(PATH_STALL_MARKER));
  });

  it("no stall without review-pass verdict or under 24h", () => {
    const fresh = laneTicket({
      labels: { nodes: [{ name: "repo:mintlify-docs" }, { name: PASS_LABEL }] },
      comments: { nodes: [{ ...passComment, createdAt: new Date(now - 2 * 60 * 60 * 1000).toISOString() }] },
    });
    assert.equal(
      pathStallEligible({ ticket: fresh, headSha: HEAD, pathsVeto: true, checksOk: true, liveBlocker: false, nowMs: now, needsHumanInputChildNames: [...NEEDS_HUMAN_INPUT_STATUS_NAMES] })
        .eligible,
      false,
    );
    assert.equal(
      pathStallEligible({ ticket: laneTicket(), headSha: HEAD, pathsVeto: true, checksOk: true, liveBlocker: false, nowMs: now, needsHumanInputChildNames: [...NEEDS_HUMAN_INPUT_STATUS_NAMES] })
        .eligible,
      false,
    );
  });
});

describe("hand-merge check (WR-48828)", () => {
  const HEAD = "a".repeat(40);
  const REPO_HAND = "wellsroderick-gif/mintlify-docs";
  const baseInput = {
    repo: REPO_HAND,
    pr: 42,
    headRef: "cursor/wr-48828-x",
    title: "feat(WR-48828): path veto hand merge",
    headSha: HEAD,
    state: "OPEN",
    draft: false,
    baseRef: "main",
    files: [{ filename: "scripts/ci/help-hand-merge.mjs" }],
    runs: [{ id: 1, created_at: "2026-11-30T10:00:00Z", status: "completed", conclusion: "success" }],
    mergeable: true,
    ticket: laneTicket({
      labels: { nodes: [{ name: "repo:mintlify-docs" }, { name: PASS_LABEL }] },
      comments: {
        nodes: [{ createdAt: "2026-11-28T00:00:00Z", body: `${REVIEW_MARKER}\n**Review (command-admin):** pass\nReviewed-SHA: ${HEAD}` }],
      },
    }),
    blockers: { blockers: [], truncated: false },
    blockerCtx: { releases: [], mergedKeys: new Set() },
    needsHumanInputChildNames: [...NEEDS_HUMAN_INPUT_STATUS_NAMES],
  };

  it("path-vetoed lane PR with gh CLI MERGEABLE string is ADMIN REQUIRED (WR-68160-SMK-1)", () => {
    const r = evaluateHandMergeCheck({ ...baseInput, mergeable: "MERGEABLE" });
    assert.equal(r.ok, true);
    assert.equal(r.adminRequired, true);
    assert.equal(r.refusals.length, 0);
  });

  it("path-vetoed lane PR is ADMIN REQUIRED with one admin-merge line", () => {
    const r = evaluateHandMergeCheck(baseInput);
    assert.equal(r.ok, true);
    assert.equal(r.adminRequired, true);
    assert.match(r.message ?? "", /ADMIN REQUIRED/);
    assert.equal(r.adminMergeLine, adminMergeCommandLine({ repo: REPO_HAND, pr: 42, headSha: HEAD }));
    assert.equal(
      adminRequiredHandMergeText({ pr: 42, key: "WR-48828", vetoed: ["scripts/ci/help-hand-merge.mjs"], repo: REPO_HAND, headSha: HEAD })
        .split("\n")
        .filter((l) => l.trim().startsWith("gh ")).length,
      1,
    );
  });

  it("content-only lane PR is CLEAR", () => {
    const r = evaluateHandMergeCheck({ ...baseInput, files: [{ filename: "guides/x.mdx" }] });
    assert.equal(r.adminRequired, false);
  });

  it("WR-59983-SMK-2: spent wait + path veto is ADMIN REQUIRED, not NHI refusal", () => {
    const fx = JSON.parse(read("./release-proof-cases.json"));
    const spentWaitTicket = laneTicket({
      labels: {
        nodes: [
          { name: "repo:mintlify-docs" },
          { name: PASS_LABEL },
          { name: FLAT_NEEDS_HUMAN_INPUT_LABEL },
          { name: WAITING_ON_FIX_LABEL },
        ],
      },
      comments: {
        nodes: [{ createdAt: "2026-11-28T00:00:00Z", body: `${REVIEW_MARKER}\n**Review (command-admin):** pass\nReviewed-SHA: ${HEAD}` }],
      },
    });
    const r = evaluateHandMergeCheck({
      ...baseInput,
      ticket: spentWaitTicket,
      blockers: { blockers: [{ identifier: "WR-7165", stateType: "completed", labels: [] }], truncated: false },
      blockerCtx: { releases: [fx.release], mergedKeys: new Set() },
    });
    assert.equal(r.ok, true);
    assert.equal(r.adminRequired, true);
    assert.equal(r.refusals.length, 0);
    for (const why of r.refusals) {
      assert.doesNotMatch(why, /waiting-on-fix|needs-human-input/);
    }
  });
});

describe("closing the ticket a merged PR names", () => {
  const issue = (/** @type {any} */ over) => ({ state: { type: "unstarted" }, labels: { nodes: [] }, project: null, ...over });
  it("a help ticket closes: a help label, repo:mintlify-docs, or the Helpdesk project", () => {
    assert.equal(closeDecision(issue({ labels: { nodes: [{ name: "help-content" }] } })), "close");
    assert.equal(closeDecision(issue({ labels: { nodes: [{ name: "changelog" }] } })), "close");
    assert.equal(closeDecision(issue({ labels: { nodes: [{ name: "repo:mintlify-docs" }] } })), "close");
    assert.equal(closeDecision(issue({ project: { name: "Helpdesk & Support Integration" } })), "close");
  });
  it("a lane help ticket moves to smoke; a writer branch still closes to Done", () => {
    const help = issue({ labels: { nodes: [{ name: "repo:mintlify-docs" }] } });
    assert.equal(closeDecision(help, "cursor/wr-35114-x"), "smoke");
    assert.equal(closeDecision(help, "mintlify-mcp/wr-35114-x"), "close");
  });
  it("a WR-Games ticket is only commented on, whatever its state", () => {
    assert.equal(closeDecision(issue({ labels: { nodes: [{ name: "Bug" }] } })), "comment");
    assert.equal(closeDecision(issue({ state: { type: "started" }, project: { name: "Automation Platform" } })), "comment");
  });
  it("a terminal ticket is left alone, duplicate included", () => {
    for (const type of ["completed", "canceled", "duplicate"]) {
      assert.equal(closeDecision(issue({ state: { type }, labels: { nodes: [{ name: "help-content" }] } })), "skip");
    }
  });
  it("no ticket is nothing", () => assert.equal(closeDecision(null), "none"));
});

describe("comment bodies", () => {
  it("the hold comment leads with its marker and names the reason and head", () => {
    const b = holdCommentBody({ reason: "live blocker(s): WR-1", headSha: "abc123", at: "2026-09-24T00:00:00Z" });
    assert.equal(b.split("\n")[0], HOLD_MARKER);
    assert.match(b, /Live blocker\(s\): WR-1\./);
    assert.match(b, /abc123/);
    assert.match(b, /help-merge-review-pass/);
    assert.doesNotMatch(b, /every hour/);
  });
  it("the close comments carry the marker plus the PR number, which is what makes them once-only", () => {
    assert.equal(closedCommentBody({ prNumber: 7, mergeSha: "def", repo: REPO }).split("\n")[0], `${CLOSE_MARKER} #7`);
    assert.equal(notHelpTicketBody({ prNumber: 7, repo: REPO }).split("\n")[0], `${CLOSE_MARKER} #7`);
    assert.match(notHelpTicketBody({ prNumber: 7, repo: REPO }), /state is unchanged/);
  });
  it("the smoke comment names Ready for Smoke Test", () => {
    const b = smokeCommentBody({ prNumber: 9, mergeSha: "abc", repo: REPO });
    assert.match(b, new RegExp(SMOKE_STATE));
    assert.equal(b.split("\n")[0], `${CLOSE_MARKER} #9`);
  });
});

describe("the vendored release-proof core", () => {
  it("imports nothing, so it can be carried byte-identical", () => {
    assert.doesNotMatch(read("./release-proof-core.mjs"), /^\s*import\s/m);
  });
  it("reads a mention-link manifest", () => {
    assert.deepEqual(manifestFrom("## Manifest\n\n* [WR-7590](https://linear.app/x) title\n"), ["WR-7590"]);
  });
});

describe("the workflows keep PR code and PR text away from the Linear key", () => {
  const trusted = read("../../.github/workflows/auto-merge-help-prs.yml");
  const checks = read("../../.github/workflows/help-pr-checks.yml");

  /** Every line of every `run:` value, block scalars included. @param {string} yml */
  function runLines(yml) {
    const lines = yml.split(/\r?\n/);
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const m = /^(\s*)(?:-\s+)?run:\s*(.*)$/.exec(lines[i]);
      if (!m) continue;
      out.push(m[2]);
      if (/^[|>]/.test(m[2])) {
        for (let j = i + 1; j < lines.length && (lines[j].trim() === "" || lines[j].search(/\S/) > m[1].length); j++) out.push(lines[j]);
      }
    }
    return out;
  }

  it("no run: line in either workflow interpolates an expression", () => {
    for (const yml of [trusted, checks]) {
      assert.ok(runLines(yml).length > 0, "found no run: lines, so the scan proves nothing");
      assert.deepEqual(runLines(yml).filter((l) => l.includes("${{")), []);
    }
  });
  it("the scan catches an interpolated run: line (positive control)", () => {
    assert.equal(runLines("    steps:\n      - run: echo ${{ github.event.pull_request.title }}\n").filter((l) => l.includes("${{")).length, 1);
    assert.equal(runLines("      - name: x\n        run: |\n          echo ok\n          echo ${{ github.head_ref }}\n").filter((l) => l.includes("${{")).length, 1);
  });
  it("the trusted workflow starts only from events that run main's definition", () => {
    assert.doesNotMatch(trusted, /^\s{2}pull_request:/m);
    assert.match(trusted, /^\s{2}push:\s*$/m);
    assert.doesNotMatch(trusted, /^\s{2}pull_request_target:/m);
    assert.match(trusted, /^\s{2}workflow_run:/m);
    assert.match(trusted, /^\s{2}repository_dispatch:/m);
    assert.match(trusted, /help-merge-review-pass/);
    assert.match(trusted, /help-merge-release-unblock/);
  });
  it("every checkout in the trusted workflow is main, without persisted credentials", () => {
    const checkouts = trusted.split("uses: actions/checkout@").slice(1);
    assert.ok(checkouts.length >= 2);
    for (const c of checkouts) {
      assert.match(c.slice(0, 200), /ref: main\b/);
      assert.match(c.slice(0, 200), /persist-credentials: false/);
    }
    assert.doesNotMatch(trusted, /^\s*ref:.*(head|workflow_run|github\.sha)/m);
  });
  it("the close job runs on push to main, and checks hold no secret", () => {
    assert.match(trusted, /github\.event_name == 'push'/);
    assert.match(trusted, /help-merge-gate\.mjs close-push/);
    assert.doesNotMatch(checks, /secrets\./);
    assert.doesNotMatch(checks, /environment:/);
  });
});

describe("sweep close backstop decision (WR-68160-SMK-2)", () => {
  const laneIssue = (/** @type {any} */ over) => ({
    state: { type: "started", name: "In Progress" },
    labels: { nodes: [{ name: "repo:mintlify-docs" }, { name: PASS_LABEL }] },
    project: null,
    ...over,
  });

  it("a merged lane PR with an open help ticket should be closed on backstop", () => {
    assert.equal(closeDecision(laneIssue({}), "cursor/wr-68160-x"), "smoke");
    assert.equal(closeDecision(laneIssue({ state: { type: "completed", name: "Done" } }), "cursor/wr-68160-x"), "skip");
  });
});
