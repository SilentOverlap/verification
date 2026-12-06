# SilentCompare verification notes for reviewers

## Browser files

Save the [release checksums](https://silentoverlap.com/compare-preview/SHA256SUMS.txt) and compare them with downloads of the four files in the same folder. Compare against a previously trusted copy when available. The comparison page asks browsers to check the two page scripts and stylesheet automatically. The background worker requires a separate check. A party controlling the website could replace the files and the checksums together. These checks do not establish server behavior or retention.

## Interrupted comparisons

The browser retries brief delivery interruptions. A result and confirmation that the other browser received its result are separate events. A sustained outage can leave only one participant with a result. Check with the partner and start again with a fresh invitation when needed. A missed acknowledgment does not mean zero overlap.

## What the privacy check covers

The client fills 128 slots and pads the encrypted comparison messages. The interface does not report a partner’s list length. The match count is a lower bound, and a full 128 matches establishes the distinct count. Verification checks the ordered response against the submitted batch. It does not establish that a partner supplied a truthful or complete list.
