import React from 'react';
import { Camera, Layers } from 'lucide-react';
import {
  Perception3DCanvas,
  type CameraPreset,
  type PerceptionLayers,
  type UrdfPreset,
} from '../perception3d/Perception3DCanvas';
import { useTelemetry } from '../components/TelemetryStore';
import { useStudio } from '../components/StudioContext';
import { XcToolbar, type XcToolbarGroup } from '../components/XcToolbar';

const LAYER_KEYS: Array<{ key: keyof PerceptionLayers; label: string }> = [
  { key: 'grid', label: 'Grid' },
  { key: 'pointCloud', label: 'Cloud' },
  { key: 'occupancyGrid', label: 'Map' },
  { key: 'laserScan', label: 'Scan' },
  { key: 'tf', label: 'TF' },
  { key: 'odomTrail', label: 'Odom' },
  { key: 'rtkTrail', label: 'RTK' },
  { key: 'urdf', label: 'URDF' },
];

const CAMERA_PRESETS: Array<{ id: CameraPreset; label: string }> = [
  { id: 'perspective', label: '透视' },
  { id: 'top', label: '俯视' },
  { id: 'follow', label: '跟随' },
];

export const Perception3DPanel: React.FC = () => {
  const {
    perceptionRef,
    activeProfile,
    layers,
    setLayers,
    cameraPreset,
    setCameraPreset,
    urdfPreset,
    setUrdfPreset,
    onPerceptionStats,
  } = useStudio();
  const telemetry = useTelemetry();

  const toggleLayer = (key: keyof PerceptionLayers) => {
    setLayers((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const layerGroups: XcToolbarGroup[] = [
    {
      id: 'layers',
      label: '3D 图层开关',
      items: LAYER_KEYS.map((item) => ({
        id: `layer-${item.key}`,
        label: item.label,
        title: `切换 ${item.label} 图层`,
        icon: <Layers size={11} aria-hidden="true" />,
        pressed: layers[item.key],
        onClick: () => toggleLayer(item.key),
      })),
    },
  ];

  return (
    <div className="xc-panel-root" style={{ overflow: 'hidden' }}>
      <div id="xc-perception-viewport" className="xc-viewport-shell xc-viewport-shell--bleed">
        <div className="xc-hud-overlay" aria-label="3D 感知实时指标">
          <span>FPS {telemetry.fps}</span>
          <span className="xc-hud-overlay__sep">·</span>
          <span>PTS {telemetry.pointCount.toLocaleString()}</span>
          <span className="xc-hud-overlay__sep">·</span>
          <span>TF {telemetry.tfCount}</span>
          <span className="xc-hud-overlay__sep">·</span>
          <span>URDF {urdfPreset.toUpperCase()}</span>
        </div>

        <div className="xc-hud-controls" aria-label="视角与模型控制">
          <div className="xc-hud-seg" role="group" aria-label="视角预设">
            {CAMERA_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="xc-hud-seg__btn"
                aria-pressed={cameraPreset === preset.id ? 'true' : 'false'}
                title={`切换到${preset.label}视角`}
                onClick={() => {
                  setCameraPreset(preset.id);
                  perceptionRef.current?.setCameraPreset(preset.id);
                }}
              >
                <Camera size={11} aria-hidden="true" />
                <span>{preset.label}</span>
              </button>
            ))}
          </div>

          <div className="xc-hud-seg" role="group" aria-label="URDF 模型">
            <button
              type="button"
              className="xc-hud-seg__btn"
              aria-pressed={urdfPreset === 'quadruped' ? 'true' : 'false'}
              onClick={() => {
                const next: UrdfPreset = 'quadruped';
                setUrdfPreset(next);
                perceptionRef.current?.setUrdfPreset(next);
              }}
            >
              Quadruped
            </button>
            <button
              type="button"
              className="xc-hud-seg__btn"
              aria-pressed={urdfPreset === 'arm' ? 'true' : 'false'}
              onClick={() => {
                const next: UrdfPreset = 'arm';
                setUrdfPreset(next);
                perceptionRef.current?.setUrdfPreset(next);
              }}
            >
              6-DOF Arm
            </button>
          </div>
        </div>

        <Perception3DCanvas
          ref={perceptionRef}
          layers={layers}
          cameraPreset={cameraPreset}
          urdfPreset={urdfPreset}
          baseFrame={activeProfile.workbench.baseFrame}
          mapFrame={activeProfile.workbench.mapFrame}
          onStats={onPerceptionStats}
        />

        <div className="xc-layer-dock">
          <div className="xc-layer-dock__inner">
            <XcToolbar
              label="3D 图层显示控制"
              controlsId="xc-perception-viewport"
              groups={layerGroups}
            />
          </div>
        </div>
      </div>
    </div>
  );
};
