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
