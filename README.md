# SilentOverlap verification

Inspect what runs in your browser at [SilentOverlap](https://silentoverlap.com/) and check whether the files you receive match this snapshot. Use fictional data for both products.

| Product | What you can check | Start here |
| --- | --- | --- |
| [SilentCompare](https://silentoverlap.com/silentcompare.html) | Two browsers compare lists once. Inspect the matching code, encrypted exchange, temporary relay and cleanup tests. | [Build and verify SilentCompare](silentcompare/README.md) |
| [SilentWatch](https://silentoverlap.com/silentwatch.html) | The demo simulates two investigators. Change either investigator’s consent and see which alerts appear. The demo runs in one browser. | [Inspect the SilentWatch demo](silentwatch/README.md) |

## What happens to the data?

**SilentCompare** processes the lists in the participants’ browsers. Each browser displays the items it has in common with the other list. The [relay](silentcompare/experiments/relay/relay.mjs) handles temporary credentials, public keys, encrypted messages and delivery status. It clears messages after both browsers acknowledge receipt, cancellation before completion, or the ten-minute session deadline. A delivery receipt with the session ID and one-way digests of temporary credentials can remain in memory for up to 30 seconds after completion.

**SilentWatch is in development.** The [workspace](silentwatch/demo/investigator-demo.js) checks for a preset sample address and whether both investigators have alerts enabled. The [partner view](silentwatch/demo/receiving-agency-demo.js) shows a scripted example. These files demonstrate the intended experience. They do not operate a live watchlist network.

The [privacy notice](https://silentoverlap.com/privacy.html) covers hosting metadata and the separate interest form. This repository contains no submission records.

## Verify this snapshot

Read the scripts first. With Node.js 24 and pnpm 11.25.0, run these commands from the repository root.

```sh
node silentwatch/verify.mjs
cd silentcompare
pnpm install --frozen-lockfile --ignore-scripts
pnpm run build
node scripts/verify.mjs --live
```

The checks compare eight public demo files and five comparison files. They do not start a session or submit a form. If a file differs, check whether the site has been updated before relying on the result.

Matching files show what the website served to you at the time of the check. They cannot establish which server code is deployed, what a hosting provider logs, or what another participant does with a result. See [verification limits and interrupted comparisons](silentcompare/VERIFICATION.md).

## Suggest an improvement

For general feedback, [open an issue](https://github.com/SilentOverlap/verification/issues) with a fictional example, what you expected and what happened. Issues are public. Leave out real identifiers, invitations, pairing codes, credentials and screenshots of private sessions.

For a possible security vulnerability, use the [private feedback form](https://silentoverlap.com/silentwatch.html#interest) to request a follow-up. Keep exploit details out of the form and public issues.

This is a review snapshot dated December 10, 2026. Third-party license notices are in [notices](silentcompare/notices/).
