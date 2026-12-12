/**
 * Coordinates safe link/profile switching handover: waits for explicit gateway lease release
 * or the 1300ms handover timeout (1000ms lease + 300ms margin) before tearing down.
 */
export class SessionCoordinator {
  public deadline = 0;
  private active = false;

  constructor(
    private readonly clock: () => number = () => Date.now(),
    private readonly handoverTimeoutMs = 1300,
  ) {}

  get isActive(): boolean {
    return this.active;
  }

  begin(connected: boolean): void {
    this.active = true;
    this.deadline = connected ? this.clock() + this.handoverTimeoutMs : this.clock();
  }

  released(owner: string, sessionId: string, receiptAccepted: boolean): boolean {
    if (!this.active) return true;
    if (receiptAccepted) return true;
    if (owner !== sessionId) return true;
    return this.clock() >= this.deadline;
  }

  finish(): void {
    this.active = false;
    this.deadline = 0;
  }
}
