/*
 * Sends changing values (a turning knob) at a controlled rate: for each key
 * one request at a time, started at least `intervalMs` apart. A value that is
 * replaced while it waits is never sent; the last one always is, and it is
 * sent last. Pure (no DOM), so it is unit-tested in Node.
 */
export class LatestSender {
  #send;
  #intervalMs;
  #wait;
  #waiting = new Map();
  #busy = new Set();
  #unanswered = new Set();

  /** `send(value)` resolves when the request has been answered (or given up); it must not reject. */
  constructor(send, { intervalMs = 50, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
    this.#send = send;
    this.#intervalMs = intervalMs;
    this.#wait = wait;
  }

  push(key, value) {
    this.#waiting.set(key, value);
    if (!this.#busy.has(key)) {
      this.#drain(key);
    }
  }

  /** Forgets what is still waiting (the run it was for is over). Resolves when the requests already sent are answered. */
  clear() {
    this.#waiting = new Map();
    this.#busy = new Set();
    return Promise.all(this.#unanswered);
  }

  async #drain(key) {
    const waiting = this.#waiting;
    const busy = this.#busy;
    busy.add(key);
    while (waiting.has(key) && waiting === this.#waiting) {
      const value = waiting.get(key);
      waiting.delete(key);
      const answer = this.#send(value);
      this.#unanswered.add(answer);
      await Promise.all([answer.finally(() => this.#unanswered.delete(answer)), this.#wait(this.#intervalMs)]);
    }
    busy.delete(key);
  }
}
