/**
 * How often a service that everyone shares may be asked: one caller at a time, a bounded burst, and
 * a slow steady rate after it (`Pace`).
 */

type PaceLimits = {
  /** The least time between two requests, whoever makes them. */
  intervalMs: number;
  /** How many requests may go out at `intervalMs` before the steady rate applies. */
  burst: number;
  /** The steady rate: one request more is allowed each time this long has passed, up to `burst`. */
  steadyMs: number;
};

/** The time, and a call later: what a test gives its own of. */
type Clock = {
  now(): number;
  /** Calls `run` in `ms`, unless the answer is called first. */
  later(run: () => void, ms: number): () => void;
};

const SYSTEM_CLOCK: Clock = {
  now: Date.now,
  later: (run, ms) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};

/**
 * Hands out turns to ask one service. Callers wait in two lines: those with a person waiting for the
 * answer (`urgent`), and the rest. An urgent caller goes first and waits only for `intervalMs`; the
 * request still counts, so the others wait the longer for it and the steady rate holds over time.
 *
 * One timer serves both lines, and none runs while nobody waits.
 */
export class Pace {
  private urgent: (() => void)[] = [];
  private patient: (() => void)[] = [];
  /** Requests allowed now beyond the steady rate; negative when urgent ones went ahead of it. */
  private allowance: number;
  private countedAt: number;
  private nextAt = 0;
  private cancelTimer: (() => void) | undefined;

  constructor(private limits: PaceLimits, private clock: Clock = SYSTEM_CLOCK) {
    this.allowance = limits.burst;
    this.countedAt = clock.now();
  }

  /** Resolves when the caller may make its one request. */
  turn(opts: { urgent: boolean }): Promise<void> {
    return new Promise((resolve) => {
      (opts.urgent ? this.urgent : this.patient).push(resolve);
      this.serve();
    });
  }

  /** Give nobody a turn for `ms`. */
  hold(ms: number): void {
    this.nextAt = Math.max(this.nextAt, this.clock.now() + ms);
    this.serve();
  }

  /** Give everyone who waits their turn at once: for a service that is not going to be asked. */
  release(): void {
    for (const go of [...this.urgent.splice(0), ...this.patient.splice(0)]) go();
    this.serve();
  }

  /** Whether the burst is spent, so that callers without a person waiting go at the steady rate. */
  get steady(): boolean {
    this.count();
    return this.allowance < 1;
  }

  private count(): void {
    const now = this.clock.now();
    this.allowance = Math.min(this.limits.burst, this.allowance + (now - this.countedAt) / this.limits.steadyMs);
    this.countedAt = now;
  }

  private serve(): void {
    this.cancelTimer?.();
    this.cancelTimer = undefined;
    while (this.urgent.length > 0 || this.patient.length > 0) {
      this.count();
      const now = this.clock.now();
      const allowedAt = this.urgent.length > 0 ? now : now + Math.max(0, 1 - this.allowance) * this.limits.steadyMs;
      const at = Math.max(this.nextAt, allowedAt);
      if (at > now) {
        this.cancelTimer = this.clock.later(() => this.serve(), Math.ceil(at - now));
        return;
      }
      this.allowance -= 1;
      this.nextAt = now + this.limits.intervalMs;
      (this.urgent.shift() ?? this.patient.shift())!();
    }
  }
}
