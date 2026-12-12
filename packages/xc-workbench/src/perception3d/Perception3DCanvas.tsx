import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import type { TelemetryEnvelope } from '@xc-wiki/xc-core';
import {
  DEFAULT_PERCEPTION_LAYERS,
  Perception3DEngine,
  type CameraPreset,
  type PerceptionLayers,
  type PerceptionStats,
  type UrdfPreset,
} from './Perception3DEngine';

export type { CameraPreset, PerceptionLayers, PerceptionStats, UrdfPreset };
export { DEFAULT_PERCEPTION_LAYERS };

export interface Perception3DCanvasHandle {
  ingestTelemetry: (envelope: TelemetryEnvelope) => void;
  resetEnuOrigin: () => void;
  resetScene: () => void;
  setCameraPreset: (preset: CameraPreset) => void;
  setLayers: (layers: Partial<PerceptionLayers>) => void;
  setUrdfPreset: (preset: UrdfPreset) => void;
  setUrdfXml: (xml: string) => void;
  pause: () => void;
  resume: () => void;
}

export interface Perception3DCanvasProps {
  layers?: Partial<PerceptionLayers>;
  cameraPreset?: CameraPreset;
  urdfPreset?: UrdfPreset;
  urdfXml?: string;
  baseFrame?: string;
  mapFrame?: string;
  onStats?: (stats: PerceptionStats) => void;
  className?: string;
}

/**
 * Thin React wrapper hosting the imperative WebGL2 Three.js Perception3DEngine.
 * Implements efficient background processing by attaching `contentvisibilityautostatechange`
 * directly on the `.xc-viewport-host` element, with an IntersectionObserver fallback.
 */
export const Perception3DCanvas = forwardRef<Perception3DCanvasHandle, Perception3DCanvasProps>(
  function Perception3DCanvas(
    {
      layers,
      cameraPreset = 'perspective',
      urdfPreset = 'quadruped',
      urdfXml,
      baseFrame = 'base_link',
      mapFrame = 'map',
      onStats,
      className,
    },
    ref,
  ) {
    const hostRef = useRef<HTMLDivElement | null>(null);
    const engineRef = useRef<Perception3DEngine | null>(null);
    const onStatsRef = useRef(onStats);
    onStatsRef.current = onStats;
    const appliedUrdfRef = useRef<{ preset: UrdfPreset; xml: string | undefined }>({
      preset: urdfPreset,
      xml: urdfXml,
    });

    useEffect(() => {
      const host = hostRef.current;
      if (!host) return;

      const engine = new Perception3DEngine(host, {
        layers,
        cameraPreset,
        urdfPreset,
        urdfXml,
        baseFrame,
        mapFrame,
        onStats: (stats) => onStatsRef.current?.(stats),
      });
      engineRef.current = engine;
      appliedUrdfRef.current = { preset: urdfPreset, xml: urdfXml };

      const supportsContentVisibility =
        typeof document !== 'undefined' &&
        'contentVisibility' in document.documentElement.style;

      let cleanupViewportObserver: (() => void) | undefined;

      if (supportsContentVisibility) {
        // Attach directly to the element with `content-visibility: auto` (does not bubble reliably)
        const handleAutoStateChange = (event: Event) => {
          const skipped = Boolean((event as Event & { skipped?: boolean }).skipped);
          if (skipped) {
            engine.pause();
          } else if (document.visibilityState !== 'hidden') {
            engine.resume();
          }
        };
        host.addEventListener('contentvisibilityautostatechange', handleAutoStateChange);
        cleanupViewportObserver = () => {
          host.removeEventListener('contentvisibilityautostatechange', handleAutoStateChange);
        };
      } else if (typeof IntersectionObserver !== 'undefined') {
        const observer = new IntersectionObserver(
          (entries) => {
            const entry = entries[entries.length - 1];
            if (!entry) return;
            if (entry.isIntersecting && document.visibilityState !== 'hidden') {
              engine.resume();
            } else {
              engine.pause();
            }
          },
          { threshold: 0.01 },
        );
        observer.observe(host);
        cleanupViewportObserver = () => observer.disconnect();
      }

      const handleVisibilityChange = () => {
        if (document.visibilityState === 'hidden') {
          engine.pause();
        } else {
          engine.resume();
        }
      };
      document.addEventListener('visibilitychange', handleVisibilityChange);

      return () => {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
        cleanupViewportObserver?.();
        engine.dispose();
        engineRef.current = null;
      };
    }, []);

    useEffect(() => {
      if (layers) {
        engineRef.current?.setLayers(layers);
      }
    }, [layers]);

    useEffect(() => {
      engineRef.current?.setCameraPreset(cameraPreset);
    }, [cameraPreset]);

    useEffect(() => {
      if (urdfXml) {
        if (appliedUrdfRef.current.xml !== urdfXml) {
          appliedUrdfRef.current = { preset: urdfPreset, xml: urdfXml };
          engineRef.current?.setUrdfXml(urdfXml);
        }
      } else if (
        appliedUrdfRef.current.xml !== undefined ||
        appliedUrdfRef.current.preset !== urdfPreset
      ) {
        appliedUrdfRef.current = { preset: urdfPreset, xml: undefined };
        engineRef.current?.setUrdfPreset(urdfPreset);
      }
    }, [urdfPreset, urdfXml]);

    useEffect(() => {
      engineRef.current?.setFrames(mapFrame, baseFrame);
    }, [mapFrame, baseFrame]);

    useImperativeHandle(
      ref,
      () => ({
        ingestTelemetry: (envelope) => engineRef.current?.ingestTelemetry(envelope),
        resetEnuOrigin: () => engineRef.current?.resetEnuOrigin(),
        resetScene: () => engineRef.current?.resetScene(),
        setCameraPreset: (preset) => engineRef.current?.setCameraPreset(preset),
        setLayers: (next) => engineRef.current?.setLayers(next),
        setUrdfPreset: (preset) => {
          engineRef.current?.setUrdfPreset(preset);
        },
        setUrdfXml: (xml) => {
          engineRef.current?.setUrdfXml(xml);
        },
        pause: () => engineRef.current?.pause(),
        resume: () => engineRef.current?.resume(),
      }),
      [],
    );

    const combinedClass = className ? `xc-viewport-host ${className}` : 'xc-viewport-host';
    return <div ref={hostRef} className={combinedClass} data-testid="xc-perception-3d-host" />;
  },
);
