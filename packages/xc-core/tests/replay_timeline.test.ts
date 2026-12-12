import { afterEach, describe, expect, it, vi } from 'vitest';
import { CdrTelemetryCodec, McapReplayTransport, generateSampleMcap } from '../src/index.js';

const sample = async (label = 'sample') => ({
  kind: 'buffer' as const, label,
  data: await generateSampleMcap({ durationSec: 4, rateHz: 10, robotType: 'QUADRUPED' }),
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('indexed playback', () => {
  it.each([0.25, 1, 4])('delivers all 200 original messages once at %sx, including shared timestamps', async rate => {
    const source = await sample();
    const replay = new McapReplayTransport({ rawOnly: true });
    const events: string[] = [];
    const decode = vi.spyOn(CdrTelemetryCodec, 'decode');
    replay.setListener({
      onConnectionChanged() {},
      onRawMessage: msg => events.push(`${msg.topic}@${msg.stampSec}`),
    });
    const state = await replay.load(source);
    expect(state.messageCount).toBe(200);
    const head = [...events];
    expect(head.length).toBeGreaterThan(1);
    expect(new Set(head.map(key => key.split('@')[1])).size).toBe(1);
    vi.useFakeTimers();
    replay.setRate(rate);
    replay.play();
    await vi.advanceTimersByTimeAsync(200);
    replay.pause();
    const paused = events.length;
    await vi.advanceTimersByTimeAsync(120);
    expect(events.length).toBe(paused);
    replay.play();
    await vi.runAllTimersAsync();
    expect(replay.getState()).toMatchObject({ playing: false, currentTimeNs: state.endTimeNs });
    expect(events).toHaveLength(200);
    expect(new Set(events).size).toBe(200);
    const first = events.splice(0);
    await replay.emitWindow(state.startTimeNs, state.endTimeNs);
    expect(events.splice(0)).toEqual(first);
    replay.play();
    await vi.runAllTimersAsync();
    expect(events).toEqual(first);
    expect(decode).not.toHaveBeenCalled();
    replay.disconnect();
  });

  it('resumes the active clock after a superseding seek without sending future frames', async () => {
    const replay = new McapReplayTransport();
    const stamps: number[] = [];
    replay.setListener({ onConnectionChanged() {}, onRawMessage: msg => stamps.push(msg.stampSec) });
    const { startTimeNs, endTimeNs } = await replay.load(await sample());
    stamps.length = 0;
    vi.useFakeTimers();
    replay.play();
    const target = startTimeNs + 2_500_000_000n;
    const stale = replay.seek(startTimeNs + 100_000_000n);
    const current = replay.seek(target);
    expect(await stale).toEqual([]);
    expect((await current).length).toBeGreaterThan(0);
    expect(Math.min(...stamps)).toBeGreaterThan(Number(startTimeNs) / 1e9 + 2);
    expect(Math.max(...stamps)).toBe(Number(target) / 1e9);
    await vi.runAllTimersAsync();
    expect(replay.getState()).toMatchObject({ playing: false, currentTimeNs: endTimeNs });
    replay.disconnect();
  });

  it('rejects late data after replacing or closing a source', async () => {
    const replay = new McapReplayTransport();
    const source = await sample('latest');
    const stale = replay.load({ ...source, label: 'old' });
    await Promise.all([stale, replay.load(source)]);
    expect(replay.getState()).toMatchObject({ active: true, sourceLabel: 'latest' });
    const closing = replay.load(source);
    replay.disconnect();
    await closing;
    expect(replay.getState()).toMatchObject({ active: false, sourceLabel: '', messageCount: 0 });
    expect(replay.isFresh()).toBe(false);
  });
});
