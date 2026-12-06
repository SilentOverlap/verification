import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRelay } from '../experiments/relay/relay.mjs';

const allowed = new Set([
  'style.css', 'compare.mjs', 'navigation.mjs',
  'relay-session.html', 'relay-session.js', 'psi-worker.js',
]);
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript' };

export function createPreview(serveRoot, { now, origin, tls } = {}) {
  if ((tls && origin?.protocol !== 'https:') || (!tls && origin)) {
    throw new Error('Staging requires HTTPS with an explicit origin');
  }
  const relay = createRelay({ now });
  const staticRoot = serveRoot.href.endsWith('/') ? serveRoot : new URL(serveRoot.href + '/');
  const handler = async (request, response) => {
    const authority = origin?.host ?? '127.0.0.1:' + server.address().port;
    if (request.headers.host !== authority) {
      response.writeHead(421).end();
      return;
    }
    const path = request.url.split('?')[0];
    if (path.startsWith('/relay/')) {
      const browserOrigin = origin?.origin ?? 'http://' + authority;
      if (request.headers.origin && request.headers.origin !== browserOrigin) {
        response.writeHead(403).end();
        return;
      }
      await relay.handle(request, response);
      return;
    }
    const file = path === '/' ? 'relay-session.html' : path.slice(1);
    if (request.method !== 'GET' || !allowed.has(file)) {
      response.writeHead(404).end();
      return;
    }
    try {
      const content = await readFile(new URL(file, staticRoot));
      response.writeHead(200, {
        'Content-Type': types[extname(file)] + '; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      }).end(content);
    } catch {
      response.writeHead(404).end();
    }
  };
  const server = tls ? createHttpsServer(tls, handler) : createHttpServer(handler);
  server.on('close', relay.close);
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const server = createPreview(new URL('../.preview/', import.meta.url));
  server.listen(8792, '127.0.0.1', () => process.stdout.write('SilentCompare preview: http://127.0.0.1:8792/\n'));
}
