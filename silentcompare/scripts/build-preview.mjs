import { cp, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const fromRoot = path => fileURLToPath(new URL(path, import.meta.url));
await cp(fromRoot('../dist'), fromRoot('../.preview'), { recursive: true });
for (const [entry, output] of [
  ['relay/relay-page.mjs', 'relay-session.js'],
  ['relay/psi-worker.mjs', 'psi-worker.js'],
]) {
  const path = '../experiments/' + entry;
  await build({
    // Stabilize esbuild's source annotations when invoked from a sibling checkout.
    absWorkingDir: fromRoot('../'),
    stdin: {
      contents: await readFile(fromRoot(path), 'utf8'),
      resolveDir: fromRoot(path.slice(0, path.lastIndexOf('/') + 1)),
    },
    outfile: fromRoot('../.preview/' + output),
    bundle: true,
    platform: 'browser',
    format: 'esm',
  });
}
