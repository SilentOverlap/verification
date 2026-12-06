# SilentWatch demo verification

**In development.** The [investigator workspace](https://silentoverlap.com/investigator-demo.html) simulates a watchlist match in one browser. You control both investigators’ choices. No second agency connects, and no ongoing monitoring takes place after the demo. Use only fictional values.

## Follow one alert

1. Download this snapshot and open the [local workspace](demo/investigator-demo.html). Keep the fictional entries and choose **Add to watchlist**. This enables current and future match alerts for the entered addresses.
2. Choose **Skip to day 8** and open the partner’s workspace in a new tab. Both views show the matching sample address and the other agency. Each keeps its own case number.
3. Choose **Replay from day 1**. Open **Manage watchlist** and pause alerts for the second sample address (`0xb2…`). Skip to day 8 again. Neither side should get a new alert. Reopen the partner view to see the new scene. Repeat with the partner’s alerts disabled instead.
4. Replay from day 1. Turn the partner’s alerts back on, resume your own and choose **Remove** for the second address before advancing. The address leaves future checks and the original submission receipt stays unchanged. Removing an entry after an alert leaves that earlier alert visible. All copies of a duplicate address are removed together. Submitting again from **Demo setup** starts a fresh scenario and enables alerts for every submitted address.
5. For a match on day 1, reload the workspace, expand **Try a current match** and select the scenario before adding the entries. Use the browser’s Network panel to confirm the form sends no addresses when you submit, pause, remove or replay.

## Test automatic expiration

In **Demo setup**, expand **Try automatic expiry** and select the seven-day option before adding the fictional entries. Advance to day 8. Authorization has expired, so no check runs. Review the entries and renew to allow a fresh day 9 check. Paused addresses stay paused and removed addresses stay removed. No missed check runs retroactively.

The timeline is simulated. The seven-day period illustrates a possible policy. Without this option, the demo continues monitoring until you pause, remove or close the case.

## Close a fictional investigation

After a match, open **Manage watchlist** and choose **Close investigation**. Cancel to keep monitoring, or confirm to stop future checks for every address in the case. The receipt keeps its original quota and completion totals. A delivered alert is labeled as an earlier alert. Repeat before day 8 to verify that closing a case without a match produces no alert. Starting another demo creates a separate scenario.

## Inspect the code

- [Investigator workspace](demo/investigator-demo.js) handles local entries and alert settings. `scheduleProgress` simulates receipts with a timer. `timeline` checks the day, whether the fixed sample is active and both sides’ alert settings. `renderAlert` displays the result. `clearDemo` resets the workspace when leaving the page.
- [Partner view](demo/receiving-agency-demo.js) reads a scenario label such as `#harbor-alert` from the link and displays a preset example. Anyone can change that label. It is a display control, never proof of consent or delivery.
- [Product page example](demo/demo.js) switches between preset scenes in the [short walkthrough](https://silentoverlap.com/silentwatch.html#example). The full marketing page, contact form and site navigation destinations are outside this snapshot.

## Compare the files with the live demo

From this directory, run `node verify.mjs` with Node.js 22 or newer. No package installation is needed. The script downloads eight public files from silentoverlap.com, compares their bytes with this copy and prints SHA-256 checksums. It sends no entries or form submissions. It exits with a failure if a file differs or cannot be retrieved. A new site release may cause a mismatch.

These checks cover the listed browser files at the time of download. They cannot verify a production watchlist service, cryptographic matching, independent agency consent, server logging or retention. The demo uses a scripted match.
