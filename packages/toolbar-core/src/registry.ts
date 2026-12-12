import type { ToolbarAppManifest } from './contracts';

export class ToolbarRegistry {
  private readonly apps = new Map<string, ToolbarAppManifest>();

  register(manifest: ToolbarAppManifest): this {
    this.apps.set(manifest.id, manifest);
    return this;
  }

  get(id: string): ToolbarAppManifest | undefined {
    return this.apps.get(id);
  }

  list(): ToolbarAppManifest[] {
    return Array.from(this.apps.values());
  }
}
