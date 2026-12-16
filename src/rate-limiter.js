/**
 * A request-rate limiter with two priorities. Every request takes a slot, and slots
 * are at least `minGapMs` apart, whatever their priority.
 *
 *  - 'high' requests (the F&O and Nifty 500 scans) are served first, in order.
 *  - 'low' requests (the NSE-only cycle) get a slot only when no high request is
 *    waiting or in flight, and none has finished in the last `lowGraceMs`. A scan's
 *    lanes go straight from one request to the next, so the grace keeps low requests
 *    out of the gaps inside a running scan; they use the pauses between scans.
 *
 * A high request that arrives while a low one holds the latest slot waits at most one
 * gap, the same as it would behind another high request.
 */
export class RateLimiter {
  /**
   * @param {number} minGapMs  minimum time between two requests
   * @param {object} [options]
   * @param {number} [options.lowGraceMs]  quiet time after a high request before low ones run (default two gaps)
   * @param {() => number} [options.now]   clock, injectable for tests
   */
  constructor(minGapMs, { lowGraceMs = 2 * minGapMs, now = Date.now } = {}) {
    this.minGapMs = minGapMs;
    this.lowGraceMs = lowGraceMs;
    this.now = now;
    this.queues = { high: [], low: [] };
    this.highActive = 0;
    this.lastHighDone = -Infinity;
    this.nextSlot = 0;
    this.pausedUntil = 0;
    this.timer = null;
  }

  /**
   * Waits for a slot. Pair every acquire with a release once the request is done.
   * @param {'high'|'low'} [priority]
   */
  acquire(priority = 'high') {
    return new Promise((resolve) => {
      this.queues[priority === 'low' ? 'low' : 'high'].push(resolve);
      this.pump();
    });
  }

  /** Marks a request finished. */
  release(priority = 'high') {
    if (priority !== 'low') {
      this.highActive = Math.max(0, this.highActive - 1);
      this.lastHighDone = this.now();
    }
    this.pump();
  }

  /** Stops handing out slots until `untilMs` (after a 429 from the data source). */
  pauseUntil(untilMs) {
    this.pausedUntil = Math.max(this.pausedUntil, untilMs);
  }

  /** Requests waiting, by priority. */
  get waiting() {
    return { high: this.queues.high.length, low: this.queues.low.length };
  }

  pump() {
    clearTimeout(this.timer);
    this.timer = null;
    const now = this.now();
    let wake = Math.max(this.nextSlot, this.pausedUntil);
    let queue = null;
    if (this.queues.high.length) {
      queue = 'high';
    } else if (this.queues.low.length) {
      const quietFrom = this.lastHighDone + this.lowGraceMs;
      if (this.highActive === 0 && now >= quietFrom) queue = 'low';
      else if (this.highActive === 0) wake = Math.max(wake, quietFrom);
      else return; // a high request in flight; its release pumps again
    }
    if (!queue && !this.queues.low.length) return;

    if (!queue || wake > now) {
      this.timer = setTimeout(() => {
        this.timer = null;
        this.pump();
      }, Math.max(1, wake - now));
      return;
    }
    this.nextSlot = now + this.minGapMs;
    if (queue === 'high') this.highActive++;
    this.queues[queue].shift()();
    this.pump();
  }
}

