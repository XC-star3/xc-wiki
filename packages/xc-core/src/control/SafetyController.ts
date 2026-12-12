import type { CommandReceipt, GatewayStatus, SafetyState } from '../contracts.js';

/**
 * Safety latch and arming authority.
 * A transport send or socket status is never treated as a safety acknowledgement.
 */
export class SafetyController {
  private _state: SafetyState = {
    latched: true,
    armed: false,
    reason: '启动锁存',
  };
  private _resetRequest = '';
  private _armRequest = '';

  constructor(private readonly persistLatch: (latched: boolean) => boolean = () => true) {}

  get state(): SafetyState {
    return this._state;
  }

  get resetRequest(): string {
    return this._resetRequest;
  }

  get armRequest(): string {
    return this._armRequest;
  }

  stop(reason: string): void {
    this._state = { latched: true, armed: false, reason };
    this._resetRequest = '';
    this._armRequest = '';
    this.persistLatch(true);
  }

  disable(reason = '已停用'): void {
    this._armRequest = '';
    this._state = {
      latched: this._state.latched,
      armed: false,
      reason: this._state.latched ? this._state.reason : reason,
    };
  }

  requestReset(request: string): void {
    this._resetRequest = request;
  }

  requestArm(request: string): void {
    this._armRequest = request;
  }

  acknowledge(
    receipt: CommandReceipt,
    status: Pick<GatewayStatus, 'emergency' | 'armed'>,
    eligible: boolean,
    centered: boolean,
  ): void {
    if (!receipt.request || receipt.request.trim().length === 0) return;

    if (receipt.request === this._resetRequest) {
      this._resetRequest = '';
      if (receipt.accepted && !status.emergency && eligible && centered) {
        if (this.persistLatch(false)) {
          this._state = { latched: false, armed: false, reason: '锁存已解除' };
        } else {
          this.stop('安全状态保存失败');
        }
      }
    }

    if (receipt.request === this._armRequest) {
      this._armRequest = '';
      if (
        receipt.accepted &&
        status.armed &&
        !status.emergency &&
        eligible &&
        centered &&
        !this._state.latched
      ) {
        this._state = { latched: false, armed: true, reason: '已使能' };
      }
    }
  }
}
