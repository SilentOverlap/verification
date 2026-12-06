import { DurableObject } from "cloudflare:workers";
import { createRelay } from "../experiments/relay/relay.mjs";

const route = /^\/relay\/([a-f0-9]{32})(?:\/(join|response|consent|offer|reply|done))?$/;
const empty = status => new Response(null, { status, headers: { "Cache-Control": "no-store" } });

export class CompareRelay extends DurableObject {
  relay = createRelay({ autoSweep: false });
  cleanup;
  cleanupAt;

  scheduleCleanup() {
    const expires = this.relay.nextExpiry();
    if (expires === this.cleanupAt) return;
    clearTimeout(this.cleanup);
    this.cleanupAt = expires;
    if (expires === Infinity) return;
    this.cleanup = setTimeout(() => {
      this.relay.sweep();
      this.scheduleCleanup();
    }, Math.max(1, expires - Date.now()));
  }

  async fetch(request) {
    const response = await this.relay.fetch(request);
    this.scheduleCleanup();
    return response;
  }
}

export async function forwardCompare(request, url, env) {
  const match = route.exec(url.pathname);
  if (!match || url.search) return empty(404);
  const origin = request.headers.get("Origin");
  if (origin && origin !== url.origin) return empty(403);
  const client = request.headers.get("CF-Connecting-IP") ?? "unknown";
  if (request.method === "POST" && !(await env.INVITE_LIMIT.limit({ key: client })).success) {
    return empty(429);
  }
  return env.COMPARE_RELAY.getByName(match[1].slice(0, 2)).fetch(request);
}
