import 'dockview/dist/styles/dockview.css';
import './styles/klein-workbench.css';
export type { RobotAccessTier, RobotTokenGrant, RobotTokenProvider } from './host';
export { XcRoboStudio as default, XcRoboStudio, type XcRoboStudioProps } from './Workbench';
export {
  type TransportKindOption,
  type WorkbenchMode,
  type WorkspacePresetId,
} from './components/StudioContext';
