import type {
  IframeSandboxConfig, ReactToolbarModule, ToolbarAppManifest, ToolbarAppProps, WebComponentConfig,
} from '@xc-wiki/toolbar-core';
import { setToolWebGL } from './resourceManager';

export type LoadedTool =
  | { kind: 'react'; passHostProps: false; component: ReactToolbarModule['default'] }
  | { kind: 'react'; passHostProps: true; component: ReactToolbarModule<ToolbarAppProps>['default'] }
  | { kind: 'frame'; config: IframeSandboxConfig }
  | { kind: 'element'; config: WebComponentConfig };

type ToolState = { manifest: ToolbarAppManifest; revision: number } & (
  | { status: 'loading' }
  | { status: 'ready'; tool: LoadedTool }
  | { status: 'failed'; message: string }
);

async function resolveTool(app: ToolbarAppManifest): Promise<LoadedTool> {
  switch (app.mountMode) {
    case 'react-component':
      if (app.passHostProps) {
        return { kind: 'react', passHostProps: true, component: (await app.loader()).default };
      }
      return { kind: 'react', passHostProps: false, component: (await app.loader()).default };
    case 'iframe-sandbox':
      return { kind: 'frame', config: app.loader ? await app.loader() : app };
    case 'web-component':
      await app.loader?.();
      await customElements.whenDefined(app.tagName);
      return { kind: 'element', config: app };
  }
}

/** Imports can't be cancelled. Only the most recent revision can commit a result. */
export class ToolLifecycle {
  private revision = 0;
  private timer?: ReturnType<typeof setTimeout>;
  constructor(private publish: (state: ToolState | null) => void) {}

  open = (manifest: ToolbarAppManifest) => {
    const revision = ++this.revision;
    clearTimeout(this.timer);
    this.publish({ manifest, revision, status: 'loading' });
    setToolWebGL(!!manifest.requiresWebGL);
    this.timer = setTimeout(() => this.fail(manifest, revision, new Error('工具加载超时')), 30_000);
    void resolveTool(manifest).then((tool) => {
      if (revision !== this.revision) return;
      clearTimeout(this.timer);
      this.publish({ manifest, revision, status: 'ready', tool });
    }, (error) => this.fail(manifest, revision, error));
  };

  fail(manifest: ToolbarAppManifest, revision: number, error: unknown) {
    if (revision !== this.revision) return;
    this.dispose();
    this.publish({ manifest, revision, status: 'failed', message: error instanceof Error ? error.message : String(error) });
  }

  dispose = () => {
    ++this.revision;
    clearTimeout(this.timer);
    setToolWebGL(false);
  };

  close = () => {
    this.dispose();
    this.publish(null);
  };
}

export type { ToolState };
