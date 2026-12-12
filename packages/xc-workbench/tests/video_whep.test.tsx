// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { WhepClient } from '@xc-wiki/xc-core';
import { VideoWhepPanel } from '../src/panels/VideoWhepPanel';

vi.mock('../src/components/StudioContext', () => {
  const video = { url: 'https://example.com/whep', protocol: 'AUTO', iceServers: [] };
  return { useStudio: () => ({ activeProfile: { video }, memoryBearerToken: '' }) };
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('cancels a reconnect when disconnected while the previous session is closing', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const created = vi.fn();
  vi.stubGlobal('RTCPeerConnection', class {
    constructor() { created(); }
    iceGatheringState = 'complete';
    addTransceiver() {}
    async createOffer() { return { sdp: 'test' }; }
    async setLocalDescription() {}
    async setRemoteDescription() {}
    close() {}
  });
  const closing = Promise.withResolvers<void>();
  const remove = vi.spyOn(WhepClient.prototype, 'deleteSession').mockReturnValue(closing.promise);
  vi.spyOn(WhepClient.prototype, 'exchangeOffer').mockResolvedValue({
    sdp: 'test', sessionUrl: 'https://example.com/session', iceServers: [], iceServerConfigs: [],
  });
  const host = document.createElement('main');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<VideoWhepPanel />));
    const [reconnect, disconnect] = host.querySelectorAll('button');
    await act(async () => reconnect!.click());
    expect(remove).toHaveBeenCalledOnce();
    await act(async () => disconnect!.click());
    await act(async () => closing.resolve());
    expect(created).toHaveBeenCalledOnce();
    expect(host.textContent).toContain('图传已断开');
  } finally {
    await act(async () => root.unmount());
  }
});
