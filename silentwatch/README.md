# SilentWatch demo verification

**In development.** The [investigator workspace](https://silentoverlap.com/investigator-demo.html) simulates a watchlist match in one browser. You control both investigators’ choices. No second agency connects, and no ongoing monitoring takes place after the demo. Use only fictional values.

## Follow one alert

1. Open [the local workspace](demo/investigator-demo.html) from a downloaded copy in your browser. Keep the sample entries, check the second address (the one beginning with `0xb2`) and choose **Add to sample watchlist**.
2. Wait for the simulated receipts. Leave the partner’s opt-in unchecked and choose **Advance demo to day 8**. Both views should be quiet. Use **View the partner’s workspace** to inspect the other side in a new tab.
3. Choose **Replay from day 1** in the first tab. Enable both opt-ins and advance again. Open the partner link again to see the updated scene. Both views should now show the sample address and identify the other agency. The receipt stays the same.
4. Repeat with either opt-in off or with the second address removed. No alert should appear. You can also use the browser’s Network panel to check that adding entries and advancing the timeline do not send the entries to a server.

## Inspect the code

- [Investigator workspace](demo/investigator-demo.js) handles entries and consent. `scheduleProgress` simulates receipts with a timer. `timeline` checks the day, the presence of a fixed sample address and both checkboxes. `renderAlert` displays the result. `clearDemo` resets the workspace when leaving the page.
- [Partner view](demo/receiving-agency-demo.js) reads a scenario label such as `#harbor-alert` from the link and displays a preset example. Anyone can change that label. It is a display control, never proof of consent or delivery.
- [Product page example](demo/demo.js) switches between preset scenes in the [short walkthrough](https://silentoverlap.com/silentwatch.html#example). The full marketing page, contact form and site navigation destinations are outside this snapshot.

## Compare the files with the live demo

From this directory, run `node verify.mjs` with Node.js 22 or newer. No package installation is needed. The script downloads eight public files from silentoverlap.com, compares their bytes with this copy and prints SHA-256 checksums. It sends no entries or form submissions. It exits with a failure if a file differs or cannot be retrieved. A new site release may cause a mismatch.

These checks cover the listed browser files at the time of download. They cannot verify a production watchlist service, cryptographic matching, independent agency consent, server logging or retention. The demo uses a scripted match.
