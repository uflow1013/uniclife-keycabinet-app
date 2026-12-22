type Bucket = { events: number[]; expiresAt: number };
const minute = 60_000;
const policy = {
  challenge: { window: minute, perSource: 12, total: 120 },
  submit: { window: minute, perSource: 10, total: 120 },
  // One administrator. Apply the shared budget to every submitted username so
  // neither switching addresses nor changing the username defeats the limit.
  password: { window: 15 * minute, perSource: 5, total: 20 },
} as const;

export class LoginLimiter {
  private readonly buckets = new Map<string, Bucket>();

  // A sliding window. Check both budgets before charging either one. The total
  // limit bounds the number of live source buckets, even under address churn.
  consume(stage: keyof typeof policy, source: string, now = Date.now()): number {
    for (const [key, bucket] of this.buckets) {
      if (bucket.expiresAt <= now) this.buckets.delete(key);
    }
    const { window, perSource, total } = policy[stage];
    const limits = [
      { key: stage, maximum: total },
      { key: stage + ':' + source, maximum: perSource },
    ];
    let wait = 0;
    for (const { key, maximum } of limits) {
      const bucket = this.buckets.get(key);
      if (!bucket) continue;
      while (bucket.events.length && bucket.events[0] <= now - window) bucket.events.shift();
      if (bucket.events.length >= maximum) wait = Math.max(wait, bucket.events[0] + window - now);
    }
    if (wait) return Math.ceil(wait / 1000);
    for (const { key } of limits) {
      const bucket = this.buckets.get(key) ?? { events: [], expiresAt: 0 };
      bucket.events.push(now);
      bucket.expiresAt = now + window;
      this.buckets.set(key, bucket);
    }
    return 0;
  }

  clearAfterSuccess(source: string): void {
    this.buckets.delete('password:' + source);
  }
}
