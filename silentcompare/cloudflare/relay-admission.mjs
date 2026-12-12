const route = /^\/relay\/([a-f0-9]{32})(?:\/(join|response|consent|offer|reply|done))?$/;
const methods = new Map([
  ['POST', ['INVITE_LIMIT', 60, ['', 'join']]],
  ['GET', ['RELAY_READ_LIMIT', 10, ['response', 'consent', 'offer', 'reply', 'done']]],
  ['PUT', ['RELAY_WRITE_LIMIT', 10, ['consent', 'offer', 'reply', 'done']]],
  ['DELETE', ['RELAY_CANCEL_LIMIT', 10, ['']]],
]);

function reject(status, seconds) {
  const headers = { 'Cache-Control': 'no-store' };
  if (seconds) headers['Retry-After'] = String(seconds);
  return new Response(null, { status, headers });
}

export async function forwardCompare(request, url, env) {
  const match = route.exec(url.pathname);
  if (!match || url.search) return reject(404);
  const origin = request.headers.get('Origin');
  if (origin !== null && origin !== url.origin) return reject(403);
  const rule = methods.get(request.method);
  if (!rule || !rule[2].includes(match[2] ?? '')) return reject(405);
  const [binding, seconds] = rule;
  // A shared network can host several pairs. Keep cancellation independent
  // and never key counters on invitations, session IDs or authorization headers.
  const key = request.headers.get('CF-Connecting-IP') || 'unknown';
  try {
    const result = await env[binding].limit({ key });
    if (result?.success === false) return reject(429, seconds);
    if (result?.success !== true) return reject(503);
  } catch {
    return reject(503);
  }
  if (request.method === 'DELETE' && Number(request.headers.get('Content-Length')) > 0) return reject(400);
  if (Number(request.headers.get('Content-Length')) > 25_000) return reject(413);
  const headers = new Headers();
  if (request.method !== 'POST' || match[2] === 'join') {
    if (!/^Bearer [0-9a-f]{64}$/.test(request.headers.get('Authorization') ?? '')) return reject(404);
    headers.set('Authorization', request.headers.get('Authorization'));
  }
  // The connection address is used at the edge only. Construct a new request
  // so client metadata, cookies and unrelated headers stay out of the mailbox.
  const options = {method: request.method, headers};
  if (request.method === 'POST' || request.method === 'PUT') {
    if (request.headers.get('Content-Type') === 'application/json') headers.set('Content-Type', 'application/json');
    options.body = request.body;
    options.duplex = 'half';
  }
  const forwarded = new Request(url, options);
  return env.COMPARE_RELAY.getByName(match[1].slice(0, 2)).fetch(forwarded);
}
