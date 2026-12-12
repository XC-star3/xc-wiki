import type { ToolbarAppProps } from '@xc-wiki/toolbar-core';
import { XcRoboStudio } from '@xc-wiki/xc-workbench';
import { requestRobotToken } from './edgeAuth';
import { studioTheme } from './theme';

export default function RoboStudioAdapter({ theme, onClose, onToggleExpand }: ToolbarAppProps) {
  return (
    <XcRoboStudio
      mode="embedded"
      initialTransport="mock"
      {...studioTheme(theme)}
      requestToken={requestRobotToken}
      authLabel="ESA 边缘鉴权"
      onClose={onClose}
      onToggleExpand={onToggleExpand}
    />
  );
}
