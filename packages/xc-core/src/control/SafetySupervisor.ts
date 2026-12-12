export interface AxisSample {
  value: number;
  atMs: number;
}

/**
 * Tracks input freshness and the unified 300ms continuous centered dwell requirement.
 * Rejects non-finite, future, stale (> timeoutMs), and out-of-order samples.
 */
export class SafetySupervisor {
  private readonly samples = new Map<string, AxisSample>();
  private centeredAt: number | null = null;
  private _requiredAxes: Set<string> = new Set();
  public timeoutMs: number;

  constructor(
    private readonly clock: () => number = () => Date.now(),
    timeoutMs = 250,
  ) {
    this.timeoutMs = timeoutMs;
  }

  get requiredAxes(): Set<string> {
    return this._requiredAxes;
  }

  set requiredAxes(axes: Iterable<string>) {
    this._requiredAxes = new Set(axes);
    this.clear();
  }

  accept(id: string, value: number, receivedAt: number = this.clock()): void {
    const now = this.clock();
    if (!Number.isFinite(value) || receivedAt > now || now - receivedAt > this.timeoutMs) {
      return;
    }
    const existing = this.samples.get(id);
    if (existing !== undefined && receivedAt < existing.atMs) {
      return;
    }
    // A gap > timeoutMs must break the 300ms dwell before inserting a fresh sample.
    this.updateCenter();
    this.samples.set(id, { value: value === 0 ? 0 : value, atMs: receivedAt });
    this.updateCenter();
  }

  fresh(): boolean {
    if (this._requiredAxes.size === 0) return false;
    const now = this.clock();
    for (const id of this._requiredAxes) {
      const sample = this.samples.get(id);
      if (!sample) return false;
      const age = now - sample.atMs;
      if (age < 0 || age > this.timeoutMs) return false;
    }
    return true;
  }

  centered(): boolean {
    this.updateCenter();
    return this.centeredAt !== null && this.clock() - this.centeredAt >= 300;
  }

  centeredDwellMs(): number {
    this.updateCenter();
    if (this.centeredAt === null) return 0;
    return Math.max(0, this.clock() - this.centeredAt);
  }

  values(): Record<string, number> {
    const now = this.clock();
    const result: Record<string, number> = {};
    for (const [id, sample] of this.samples.entries()) {
      const age = now - sample.atMs;
      if (age >= 0 && age <= this.timeoutMs) {
        result[id] = sample.value;
      }
    }
    return result;
  }

  clear(): void {
    this.samples.clear();
    this.centeredAt = null;
  }

  ageMs(): number {
    if (this._requiredAxes.size === 0) return Number.POSITIVE_INFINITY;
    const now = this.clock();
    let maxAge = 0;
    for (const id of this._requiredAxes) {
      const sample = this.samples.get(id);
      if (!sample) return Number.POSITIVE_INFINITY;
      const age = now - sample.atMs;
      if (age > maxAge) maxAge = age;
    }
    return maxAge;
  }

  private updateCenter(): void {
    if (!this.fresh()) {
      this.centeredAt = null;
      return;
    }
    for (const id of this._requiredAxes) {
      if (this.samples.get(id)?.value !== 0) {
        this.centeredAt = null;
        return;
      }
    }
    if (this.centeredAt === null) {
      this.centeredAt = this.clock();
    }
  }
}
