// Compare the files reviewers can inspect with the exact public demo URLs.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const assets = [
  'investigator-demo.html',
  'investigator-demo.js?v=authorization-expiry',
  'receiving-agency-demo.html',
  'receiving-agency-demo.js?v=watch-alerts',
  'demo.js?v=watch-manage',
  'investigator-demo.css?v=authorization-expiry',
  'site.css?v=site-review',
  'mark.svg',
];
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
for (const asset of assets) {
  const name = asset.split('?')[0];
  try {
    const reference = await readFile(new URL('./demo/' + name, import.meta.url));
    const response = await fetch('https://silentoverlap.com/' + asset, {
      redirect: 'error', signal: AbortSignal.timeout(15000),
    });
    if (response.status !== 200) throw new Error('HTTP ' + response.status);
    const downloaded = Buffer.from(await response.arrayBuffer());
    if (!reference.equals(downloaded)) {
      throw new Error('different bytes, local SHA-256 ' + digest(reference) +
        ', live SHA-256 ' + digest(downloaded));
    }
    console.log('Match', name, digest(reference));
  } catch (error) {
    process.exitCode = 1;
    console.error('Check failed', name, error.message);
  }
}
