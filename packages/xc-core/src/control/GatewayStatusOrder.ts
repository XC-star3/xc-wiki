export type GatewayStatusOrderResult = 'ACCEPT' | 'RESTART' | 'STALE';

/**
 * Enforces monotonic gateway status sequence ordering within an epoch,
 * detects gateway restarts on new epochs, and permanently rejects retired epochs.
 */
export class GatewayStatusOrder {
  private epoch = '';
  private sequence = 0;
  private readonly retired = new Set<string>();

  accept(nextEpoch: string, nextSequence: number): GatewayStatusOrderResult {
    if (
      !nextEpoch ||
      nextEpoch.trim().length === 0 ||
      !Number.isInteger(nextSequence) ||
      nextSequence <= 0 ||
      this.retired.has(nextEpoch)
    ) {
      return 'STALE';
    }

    if (nextEpoch === this.epoch) {
      if (nextSequence <= this.sequence) {
        return 'STALE';
      }
      this.sequence = nextSequence;
      return 'ACCEPT';
    }

    const restart = this.epoch.length > 0;
    if (restart) {
      this.retired.add(this.epoch);
    }
    this.epoch = nextEpoch;
    this.sequence = nextSequence;
    return restart ? 'RESTART' : 'ACCEPT';
  }

  reset(): void {
    this.epoch = '';
    this.sequence = 0;
    this.retired.clear();
  }
}
