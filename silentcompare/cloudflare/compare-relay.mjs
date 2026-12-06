import { DurableObject } from "cloudflare:workers";
import { createRelay } from "../experiments/relay/relay.mjs";

export { forwardCompare } from "./relay-admission.mjs";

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
