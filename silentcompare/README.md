# SilentCompare verification snapshot

This standalone snapshot covers the two-browser comparison at [SilentCompare](https://silentoverlap.com/compare-preview/relay-session.html). It includes the browser source, local relay, Cloudflare relay adapter and synthetic tests. Use fictional lists only. The project is experimental and has not undergone an independent security audit.

## Check the browser build

Use Node.js 24 and pnpm 11.25.0. Extract the files to a fresh directory. Preserve the directory layout and line endings. Run these commands from the directory containing this README.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm run build
node scripts/verify.mjs
node scripts/verify.mjs --live
```

The first verification reads local files only. The second downloads the comparison page and four public assets and compares their bytes with your build. It sends no sample list. A newer website release can cause a mismatch. Compare the saved reference checksums and investigate any difference before trusting the build. See [review notes](VERIFICATION.md).

The verifier rebuilds the HTML from the local template by adding the same SHA-384 integrity attributes as the website. It checks the page, browser module, background worker, navigation and styles. It cannot check hosting settings, server execution, analytics or deployment history. The Cloudflare adapter uses a relative import adjusted for this snapshot. The local demo opens directly to the comparison.

## Test locally

```sh
pnpm exec playwright install chromium
pnpm test
pnpm start
```

Open the printed loopback address in two browser contexts on one computer. Use one to create an invitation, then open that link in the other. Check every group of the pairing code before confirming. Use fictional lists with a known intersection. The home link expects a separate local website and is outside this snapshot.

## Where to inspect

| Question | Source |
| --- | --- |
| How are lines normalized, padded and matched? | [Comparison logic](experiments/browser-psi/psi.mjs) |
| How are keys, consent and encrypted messages handled? | [Session](experiments/session/session.mjs) |
| What runs in the browser and its worker? | [Page](experiments/relay/relay-page.mjs) and [worker](experiments/relay/psi-worker.mjs) |
| What enters the temporary mailbox? | [Relay](experiments/relay/relay.mjs) and [hosting adapter](cloudflare/compare-relay.mjs) |
| What happens when a message is altered or delivery fails? | [Browser tests](experiments/relay/resilience.test.mjs) |

The relay can see routing, timing, temporary access credentials, public keys and encrypted messages. Session messages are held in memory until cancellation, expiration or bilateral completion. A short receipt can remain for up to 30 seconds. Infrastructure may separately process connection information. The [privacy notice](https://silentoverlap.com/privacy.html) also describes the separate website inquiry form.

The checks do not establish that a participant entered truthful data. A partner can test guesses. A modified browser, compromised device or changed website can defeat assumptions. Simultaneous receipt is not guaranteed. Verification of ordered responses is one protocol check, not a proof of security against all malicious participants.

## Review and feedback

Send general suggestions through the [feedback form](https://silentoverlap.com/silentwatch.html#interest). For a suspected vulnerability, request a private follow-up there without posting exploit details, invitations, access tokens or real records. Include only synthetic examples in proposed tests.
