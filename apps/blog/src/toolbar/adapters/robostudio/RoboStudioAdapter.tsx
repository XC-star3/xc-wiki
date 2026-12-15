import type { ToolbarAppProps } from '@xc-wiki/toolbar-core';
import { XcRoboStudio, type RobotAuthProvider } from '@xc-robostudio/studio';
import '@xc-robostudio/studio/styles.css';
import { requestRobotToken } from './robotAuth';
import { studioTheme } from './theme';

const robotAuthProvider: RobotAuthProvider = {
  label: 'XC.WIKI 分级授权',
  requestToken: requestRobotToken,
};
const presets = ['focus', 'quad', 'control-video', 'mcap-replay', 'diagnostics'] as const;

export default function RoboStudioAdapter({ theme }: ToolbarAppProps) {
  return (
    <XcRoboStudio
      mode="embedded"
      runtime="web"
      initialTransport="mock"
      initialPreset="focus"
      presetIds={presets}
      {...studioTheme(theme)}
      authProvider={robotAuthProvider}
    />
  );
}
