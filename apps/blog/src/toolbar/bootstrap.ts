import type { OpenToolbarDetail } from '@xc-wiki/toolbar-core';
import type { ToolbarController } from './ToolbarShell';

type Request = { kind: 'tool'; detail?: OpenToolbarDetail } | { kind: 'palette'; toggle?: boolean };
type Runtime = { mountToolbar(): Promise<ToolbarController> };

/** Keep a single pending intent through both the dynamic import and React's first commit. */
export function installToolbarBootstrap(
  error: HTMLElement,
  load: () => Promise<Runtime>,
  loadingEl?: HTMLElement,
) {
  const events = new AbortController();
  const options = { signal: events.signal };
  const retry = error.querySelector<HTMLButtonElement>('[data-retry]')!;
  let runtime: Runtime | undefined;
  let controller: ToolbarController | undefined;
  let pending: Request | undefined;
  let activeTrigger: HTMLElement | undefined;
  let loadingTimer: number | undefined;
  let loading = false;

  function clearLoadingFeedback() {
    if (loadingTimer !== undefined) {
      window.clearTimeout(loadingTimer);
      loadingTimer = undefined;
    }
    if (loadingEl) loadingEl.hidden = true;
    if (activeTrigger) {
      activeTrigger.removeAttribute('aria-busy');
      activeTrigger = undefined;
    }
  }

  function beginLoadingFeedback(trigger?: HTMLElement) {
    clearLoadingFeedback();
    if (trigger) {
      activeTrigger = trigger;
      trigger.setAttribute('aria-busy', 'true');
    }
    if (loadingEl) {
      loadingTimer = window.setTimeout(() => {
        if (pending && loading) loadingEl.hidden = false;
      }, 120);
    }
  }

  function cancel() {
    pending = undefined;
    error.hidden = true;
    clearLoadingFeedback();
  }

  async function open(request: Request, trigger?: HTMLElement) {
    if (request.kind === 'palette' && request.toggle && pending?.kind === 'palette' && loading) {
      cancel();
      return;
    }
    pending = request;
    error.hidden = true;
    if (loading) return;
    if (!controller) {
      loading = true;
      beginLoadingFeedback(trigger);
      try {
        runtime ??= await load();
        if (!pending) return;
        controller = await runtime.mountToolbar();
      } catch {
        if (pending) {
          retry.textContent = runtime ? '重试' : '刷新并重试';
          error.hidden = false;
        }
        return;
      } finally {
        loading = false;
        clearLoadingFeedback();
      }
    }
    const latest = pending;
    pending = undefined;
    if (latest?.kind === 'tool') controller.openToolbar(latest.detail);
    if (latest?.kind === 'palette') controller.openCommandPalette(latest.toggle);
  }

  retry.addEventListener('click', () => {
    if (!pending || loading) return;
    if (runtime) {
      void open(pending);
      return;
    }
    // A failed module fetch can stay cached for the entire document lifetime.
    // Carry only the requested UI across this user-initiated reload.
    history.replaceState({ ...history.state, xcToolbarRetry: pending }, '');
    location.reload();
  }, options);
  error.querySelector('[data-dismiss]')!.addEventListener('click', cancel, options);
  document.addEventListener('click', event => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLElement>('[data-cmdk-trigger], [data-toolbar-trigger]');
    if (!button) return;
    event.preventDefault();
    if (button.hasAttribute('data-cmdk-trigger')) void open({ kind: 'palette' }, button);
    else void open({ kind: 'tool', detail: { appId: button.dataset.toolbarTrigger || undefined } }, button);
  }, options);

  window.addEventListener('keydown', event => {
    if (event.key === 'Escape' && pending && !event.defaultPrevented && !document.querySelector('dialog[open]')) {
      event.preventDefault();
      cancel();
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      if (!event.repeat) void open({ kind: 'palette', toggle: true });
    }
  }, { ...options, capture: true });
  window.addEventListener('blog:close-toolbar', cancel, options);
  window.addEventListener('blog:open-cmdk', () => void open({ kind: 'palette' }), options);
  window.addEventListener('blog:open-toolbar', event => {
    const detail = (event as CustomEvent<OpenToolbarDetail>).detail;
    void open({ kind: 'tool', detail: { appId: detail?.appId, fullscreen: detail?.fullscreen } });
  }, options);

  if (history.state?.xcToolbarRetry) {
    const { xcToolbarRetry, ...rest } = history.state;
    history.replaceState(rest, '');
    void open(xcToolbarRetry);
  }

  return () => {
    events.abort();
    cancel();
  };
}
