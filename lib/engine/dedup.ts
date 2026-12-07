// Idempotency filter. The broker delivers at-least-once, so the same event_id can show
// up twice. State is bounded with a processing-time TTL (like Flink state TTL or a
// DynamoDB conditional write with an expiry), so memory does not grow forever.

export class Deduper {
  private seen = new Map<string, number>(); // event_id -> first-seen processing time (insertion ordered)
  maxKeys = 0;
  dropped = 0;

  constructor(private ttlMs: number) {}

  /** Returns true if this is the first time we see the id within the TTL. */
  accept(eventId: string, procTime: number): boolean {
    this.evict(procTime);
    if (this.seen.has(eventId)) {
      this.dropped++;
      return false;
    }
    this.seen.set(eventId, procTime);
    if (this.seen.size > this.maxKeys) this.maxKeys = this.seen.size;
    return true;
  }

  private evict(now: number) {
    for (const [id, t] of this.seen) {
      if (now - t <= this.ttlMs) break; // Map iterates in insertion order = processing order
      this.seen.delete(id);
    }
  }

  get size() {
    return this.seen.size;
  }
}
