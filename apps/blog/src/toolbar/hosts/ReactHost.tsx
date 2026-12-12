import { Component, type ReactNode } from 'react';
import type { ToolbarAppProps } from '@xc-wiki/toolbar-core';
import type { LoadedTool } from '../runtime/lifecycle';

export class ToolBoundary extends Component<{ children: ReactNode; onError: (error: Error) => void }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error) { this.props.onError(error); }
  render() { return this.state.failed ? null : this.props.children; }
}

export function ReactHost({ tool, host }: {
  tool: Extract<LoadedTool, { kind: 'react' }>;
  host: ToolbarAppProps;
}) {
  if (tool.passHostProps) {
    const Adapter = tool.component;
    return <Adapter {...host} />;
  }
  const App = tool.component;
  return <App />;
}
