/**
 * Shared <Shot id="…" /> component (WR-32543). The `helpShotsManifest` block is generated from
 * `help-shots.manifest.json` by scripts/ci/sync-help-shots-snippet.mjs — do not hand-edit it.
 */
export const helpShotsManifest = [
  {
    "id": "event-fold-light",
    "article": "Event Page Modules (WR-50640) -- draft entry; the Help Article Writer adds the mintlify-docs manifest row",
    "spot": "The event page fold in Light, under the Event Quick Links bar, on a phone",
    "route": "/events/evfold01",
    "state": "phone 390 px, signed in as alex-martinez, going, fold on in Light",
    "alt": "The Event Quick Links bar with the Light fold strip under it: event image, name, time, place and the You're Going button",
    "file": "images/screenshots/event-fold-light.png",
    "stagedVersion": null,
    "promotedVersion": null,
    "surfaceTags": [
      "src/components/event/EventFoldStrip.tsx",
      "src/components/event/EventQuickLinks.tsx",
      "src/hooks/useEventFold.ts"
    ]
  },
  {
    "id": "event-fold-extended",
    "article": "Event Page Modules (WR-50640) -- draft entry; the Help Article Writer adds the mintlify-docs manifest row",
    "spot": "The event page fold in Extended, under the Event Quick Links bar, on a phone",
    "route": "/events/evfold01",
    "state": "phone 390 px, signed in as chris-lee, going, fold on in Extended",
    "alt": "The Event Quick Links bar with the Extended fold strip under it: one line with the event name, time and place, Going and the arrow",
    "file": "images/screenshots/event-fold-extended.png",
    "stagedVersion": null,
    "promotedVersion": null,
    "surfaceTags": [
      "src/components/event/EventFoldStrip.tsx",
      "src/components/event/EventQuickLinks.tsx",
      "src/hooks/useEventFold.ts"
    ]
  },
  {
    "id": "rules-card-official",
    "article": "Rulebook Links on Game Pages (features/rulebook-links) -- draft entry; the Help Article Writer adds the mintlify-docs manifest row",
    "spot": "Learn & Resources with the Rules card showing one Official link",
    "route": "/games/bgg-952776001",
    "state": "desktop, signed out, a develop game with one shown tier-1 link",
    "alt": "The Learn & Resources section with the Rules card showing one Official link and the report flag in its corner",
    "file": "images/screenshots/rules-card-official.png",
    "stagedVersion": null,
    "promotedVersion": null,
    "surfaceTags": [
      "src/components/game/rules/**"
    ]
  },
  {
    "id": "rules-card-sources",
    "article": "Rulebook Links on Game Pages (features/rulebook-links) -- draft entry; the Help Article Writer adds the mintlify-docs manifest row",
    "spot": "The Rules card with +N and the Rulebook Sources popover open",
    "route": "/games/bgg-952776002",
    "state": "desktop, signed out, a develop game with three shown links (Official, Trusted, Trusted)",
    "alt": "The Rulebook Sources list open under the Rules card: three rows with their Official or Trusted pill, Open and the report flag",
    "file": "images/screenshots/rules-card-sources.png",
    "stagedVersion": null,
    "promotedVersion": null,
    "surfaceTags": [
      "src/components/game/rules/**"
    ]
  },
  {
    "id": "rules-card-sources-phone",
    "article": "Rulebook Links on Game Pages (features/rulebook-links) -- draft entry; the Help Article Writer adds the mintlify-docs manifest row",
    "spot": "The Rulebook Sources list as the phone bottom sheet",
    "route": "/games/bgg-952776002",
    "state": "phone 390 px, signed out, same game",
    "alt": "The Rulebook Sources sheet on a phone: each opens in a new tab, three rows with pills, Open and the report flag",
    "file": "images/screenshots/rules-card-sources-phone.png",
    "stagedVersion": null,
    "promotedVersion": null,
    "surfaceTags": [
      "src/components/game/rules/**"
    ]
  },
  {
    "id": "rules-report-form",
    "article": "Rulebook Links on Game Pages (features/rulebook-links) -- draft entry; the Help Article Writer adds the mintlify-docs manifest row",
    "spot": "Report This Link open, no reason picked",
    "route": "/games/bgg-952776001",
    "state": "desktop, signed out, nothing sent",
    "alt": "The Report This Link form with three reasons under What's Wrong? and an optional email field",
    "file": "images/screenshots/rules-report-form.png",
    "stagedVersion": null,
    "promotedVersion": null,
    "surfaceTags": [
      "src/components/game/rules/**"
    ]
  },
  {
    "id": "account-settings",
    "article": "account-setup",
    "spot": "Setting your display name and profile photo, in Settings, Account tab",
    "route": "/users/alex-martinez/settings?tab=account",
    "state": "desktop 1280 px, light theme, signed in as alex-martinez, onboarding complete",
    "alt": "The Account Information card in Settings: the profile picture with Change Profile Picture, Display Name, Username with the profile URL, City / Zip and Primary Time Zone",
    "surfaceTags": [
      "src/components/user-settings/UserSettingsAccountTab.tsx",
      "src/components/user-settings/UserSettingsView.tsx"
    ]
  },
  {
    "id": "creating-events-wizard",
    "article": "features/creating-events",
    "spot": "The create event wizard's Type step",
    "route": "/events/new",
    "state": "desktop 1280, signed in as frank-shaw, User Hosted Event chosen, no type picked",
    "alt": "The event wizard asking What kind of event?, with Game Session, Open Game Night and Custom Event",
    "surfaceTags": [
      "src/components/event/create-event/create-event-wizard.tsx",
      "src/components/event/create-event/step-event-type.tsx",
      "src/components/event/create-event/event-host-select.tsx"
    ]
  },
  {
    "id": "group-settings-overview",
    "article": "groups/group-settings-overview",
    "spot": "The Overview section of group settings: the setup checklist, At a Glance and the analytics summary",
    "route": "/groups/bgc-verification-stage/manage",
    "state": "desktop 1280x720, signed in as frank-shaw, organizer, Overview section; develop fixture shows 2 of 3 setup items (no social link)",
    "alt": "Group settings Overview with the Finish Setting Up Your Group checklist at 2 of 3, the At a Glance stats and the analytics summary",
    "surfaceTags": [
      "src/components/group-manage/OverviewSection.tsx",
      "src/components/group-manage/overview-model.ts",
      "src/components/group-manage/OverviewAnalyticsCard.tsx",
      "src/components/group-manage/section-registry.tsx",
      "src/pages/GroupManageInner.tsx"
    ]
  },
  {
    "id": "managing-groups-members",
    "article": "features/managing-groups",
    "spot": "The Members tab, where an organizer searches the roster and opens a member's actions menu",
    "route": "/groups/bgc-verification-stage?tab=members",
    "state": "desktop 1280, signed in as frank-shaw, organizer",
    "alt": "The group Members tab with the Search members field and member cards, each with a three-dot actions button",
    "surfaceTags": [
      "src/components/group/GroupMembersTab.tsx"
    ]
  },
  {
    "id": "on-the-table-tab",
    "article": "features/on-the-table",
    "spot": "The On the Table tab on an event page, where attendees see the games being brought and the tables",
    "route": "/events/ottland01?tab=on-the-table",
    "state": "desktop 1280, signed in as frank-shaw, going",
    "alt": "An event's On the Table tab with the games attendees are bringing, a ranked vote and an open table with its seats",
    "surfaceTags": [
      "src/components/event/BringingList.tsx",
      "src/components/event/bringing-list/**",
      "src/lib/event-detail-helpers.ts",
      "src/hooks/use-bringing-list.ts",
      "src/hooks/use-event-tables.ts"
    ]
  },
  {
    "id": "quickstart-home",
    "article": "Quickstart (Get Started with WR-Games in Minutes)",
    "spot": "Step: Explore the app, the Hub home feed",
    "route": "/hub",
    "state": "desktop 1280 px, light theme, signed in as alex-martinez",
    "alt": "The signed-in Hub: the My Upcoming Events section",
    "surfaceTags": [
      "src/pages/Hub.tsx",
      "src/components/dashboard-band/**",
      "src/hooks/useDashboardBand.ts"
    ]
  },
  {
    "id": "roll-call-prompt",
    "article": "Roll Call (features/roll-call)",
    "spot": "The Roll Call banner at the top of the event page, asking a going attendee to confirm",
    "route": "/events/evrcall01",
    "state": "desktop 1280 px, signed in as alex-martinez, going, Roll Call open and not yet answered",
    "alt": "The Roll Call banner on an event page asking the attendee to confirm they are still coming, with Still Attending and Can't Make It buttons",
    "surfaceTags": [
      "src/components/event/RollCallBanner.tsx",
      "src/lib/event-fold.ts",
      "src/hooks/useEventDetailFlow.ts"
    ]
  },
  {
    "id": "rsvp-card",
    "article": "features/rsvp-and-waitlist",
    "spot": "The RSVP card's You're Going button on an event you're attending",
    "route": "/events/evfold01",
    "state": "desktop 1280, signed in as alex-martinez, going",
    "alt": "The green You're Going button at the top of the event's RSVP card",
    "surfaceTags": [
      "src/components/event/EventRSVPCard.tsx"
    ]
  }
];

/**
 * @param {{ id: string }} props
 */
export function Shot({ id }) {
  const entry = helpShotsManifest.find((row) => row.id === id);
  if (!entry) {
    return (
      <p>
        <strong>Missing screenshot manifest entry:</strong> <code>{id}</code>
      </p>
    );
  }

  const file = String(entry.file ?? "").replace(/^\/+/, "");
  if (!file.startsWith("images/screenshots/")) {
    return (
      <p>
        <strong>Invalid promoted path for</strong> <code>{id}</code>: <code>{file}</code> must live
        under <code>images/screenshots/</code>.
      </p>
    );
  }

  const src = `/${file}`;
  const alt = entry.alt ?? "";

  return (
    <Frame caption={alt}>
      <img src={src} alt={alt} />
    </Frame>
  );
}
