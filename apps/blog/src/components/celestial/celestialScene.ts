/**
 * Celestial 3D Scene Engine (Earth & Rigel + 5-Orbit Navigation)
 *
 * Adapted from Koimsurai/sora-to-ki (https://github.com/Koimsurai/sora-to-ki)
 * Copyright (C) Koimsurai — Licensed under GNU AGPL-3.0-only.
 *
 * Modifications for XC.WIKI (AGPL-3.0-only):
 * - Consolidated celestial presets into dual-body Earth (light) & Rigel (dark).
 * - Earth mode: Natural Earth monochrome binary land mask (<10 KB) controlling spherical
 *   particle density, 23.4° axial tilt, fine lat/lon graticule, Fresnel atmospheric rim,
 *   and inner Moon companion orbit.
 * - Rigel mode (β Orionis): Adapted Betelgeuse horizontal engraving strokes & concentric halo
 *   for higher-frequency blue-supergiant stellar wind waves, outward-propagating concentric
 *   wavefronts, subtle cold-blue chromatic dispersion (#60A5FA -> #002FA7), and 2 close companions.
 * - Added explicit WebGL context handoff (`dispose()`) so opening XC-RoboStudio on the
 *   homepage cleanly releases GPU memory before restoring on close.
 */

import * as THREE from 'three';
import type { CelestialTheme, ThemeVariant } from '@xc-wiki/toolbar-core';
import { EARTH_MASK_BASE64, EARTH_MASK_HEIGHT, EARTH_MASK_WIDTH } from './earthMaskData';

export interface ProjectedNode {
  x: number;
  y: number;
  visible: boolean;
  depth: number;
}

export interface CelestialSceneOptions {
  container: HTMLElement;
  initialCelestial: CelestialTheme;
  initialVariant: ThemeVariant;
  orbitCount: number;
  onProject?: (nodes: ProjectedNode[]) => void;
}

export interface CelestialSceneHandle {
  setTheme: (celestial: CelestialTheme, variant: ThemeVariant) => void;
  setHoverIndex: (index: number) => void;
  setPaused: (paused: boolean) => void;
  dispose: () => void;
}

const ORBIT_RADII = [2.35, 2.88, 3.44, 4.02, 4.62];
const EARTH_OBLIQUITY = THREE.MathUtils.degToRad(23.4);
const CAMERA_TILT = 0.42; // 24° top-down view (matching sora-to-ki TILT)
const SYSTEM_ROLL = -0.18; // ~10.3° roll (matching sora-to-ki ROLL)

interface ThemePalette3D {
  ground: THREE.Color;
  ink: THREE.Color;
  signal: THREE.Color;
  accentDeep: THREE.Color;
  isDark: boolean;
}

function paletteForVariant(variant: ThemeVariant): ThemePalette3D {
  if (variant === 'rigel') {
    return {
      ground: new THREE.Color('#0B0F17'),
      ink: new THREE.Color('#E2E8F0'),
      signal: new THREE.Color('#60A5FA'),
      accentDeep: new THREE.Color('#002FA7'),
      isDark: true,
    };
  }
  if (variant === 'earth-sunset') {
    return {
      ground: new THREE.Color('#FBF7F0'),
      ink: new THREE.Color('#292524'),
      signal: new THREE.Color('#C2410C'),
      accentDeep: new THREE.Color('#9A3412'),
      isDark: false,
    };
  }
  return {
    ground: new THREE.Color('#F8FAFC'),
    ink: new THREE.Color('#0F172A'),
    signal: new THREE.Color('#002FA7'),
    accentDeep: new THREE.Color('#1D4ED8'),
    isDark: false,
  };
}

let cachedMaskBytes: Uint8Array | null = null;
function decodeEarthMask(): Uint8Array {
  if (cachedMaskBytes) return cachedMaskBytes;
  const bin = atob(EARTH_MASK_BASE64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  cachedMaskBytes = arr;
  return arr;
}

function isLand(mask: Uint8Array, latDeg: number, lonDeg: number): boolean {
  const x = Math.min(EARTH_MASK_WIDTH - 1, Math.max(0, Math.floor(((lonDeg + 180) / 360) * EARTH_MASK_WIDTH)));
  const y = Math.min(EARTH_MASK_HEIGHT - 1, Math.max(0, Math.floor(((90 - latDeg) / 180) * EARTH_MASK_HEIGHT)));
  const idx = y * EARTH_MASK_WIDTH + x;
  return ((mask[idx >> 3] >> (idx & 7)) & 1) === 1;
}

function buildGraticuleGeometry(radius: number): THREE.BufferGeometry {
  const verts: number[] = [];
  const segs = 72;
  // Latitude circles every 30°
  for (const latDeg of [-60, -30, 0, 30, 60]) {
    const phi = THREE.MathUtils.degToRad(90 - latDeg);
    const y = radius * Math.cos(phi);
    const r = radius * Math.sin(phi);
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2;
      const a1 = ((i + 1) / segs) * Math.PI * 2;
      verts.push(r * Math.cos(a0), y, r * Math.sin(a0), r * Math.cos(a1), y, r * Math.sin(a1));
    }
  }
  // Longitude meridians every 30°
  for (let m = 0; m < 12; m++) {
    const lon = (m / 12) * Math.PI * 2;
    for (let i = 0; i < segs / 2; i++) {
      const p0 = (i / (segs / 2)) * Math.PI;
      const p1 = ((i + 1) / (segs / 2)) * Math.PI;
      verts.push(
        radius * Math.sin(p0) * Math.cos(lon),
        radius * Math.cos(p0),
        radius * Math.sin(p0) * Math.sin(lon),
        radius * Math.sin(p1) * Math.cos(lon),
        radius * Math.cos(p1),
        radius * Math.sin(p1) * Math.sin(lon),
      );
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  return geo;
}

function buildCircleLinePoints(radius: number, segments = 160): THREE.Vector3[] {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(a) * radius, 0, Math.sin(a) * radius));
  }
  return pts;
}

function buildEarthParticleGeometry(): THREE.BufferGeometry {
  const mask = decodeEarthMask();
  const totalSamples = 11500;
  const positions: number[] = [];
  const weights: number[] = []; // 1.0 = land, 0.25 = ocean
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));

  for (let i = 0; i < totalSamples; i++) {
    const y = 1 - (i / (totalSamples - 1)) * 2;
    const radiusAtY = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = goldenAngle * i;
    const x = Math.cos(theta) * radiusAtY;
    const z = Math.sin(theta) * radiusAtY;

    const latDeg = THREE.MathUtils.radToDeg(Math.asin(Math.max(-1, Math.min(1, y))));
    const lonDeg = THREE.MathUtils.radToDeg(Math.atan2(x, z));
    const land = isLand(mask, latDeg, lonDeg);

    // Keep all land particles; keep only ~16% of ocean particles for stark monochrome clarity
    if (!land && i % 6 !== 0) continue;

    const r = land ? 1.008 : 1.002;
    positions.push(x * r, y * r, z * r);
    weights.push(land ? 1.0 : 0.26);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('aWeight', new THREE.Float32BufferAttribute(weights, 1));
  return geo;
}

const EARTH_PARTICLES_VERT = /* glsl */ `
  attribute float aWeight;
  varying float vWeight;
  varying float vFacing;
  uniform float uPixelRatio;

  void main() {
    vWeight = aWeight;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vec3 viewNormal = normalize(normalMatrix * normalize(position));
    vFacing = viewNormal.z;
    gl_Position = projectionMatrix * mvPos;
    float baseSize = mix(1.8, 3.4, aWeight);
    gl_PointSize = baseSize * uPixelRatio * (8.5 / max(1.0, -mvPos.z));
  }
`;

const EARTH_PARTICLES_FRAG = /* glsl */ `
  varying float vWeight;
  varying float vFacing;
  uniform vec3 uInk;
  uniform vec3 uSignal;

  void main() {
    float d = length(gl_PointCoord - vec2(0.5));
    if (d > 0.5) discard;
    float disc = smoothstep(0.5, 0.12, d);
    float limb = smoothstep(-0.15, 0.55, vFacing);
    vec3 col = mix(uInk, uSignal, step(0.85, vWeight) * 0.24);
    float alpha = disc * mix(0.22, 0.92, vWeight) * mix(0.25, 1.0, limb);
    gl_FragColor = vec4(col, alpha);
  }
`;

const EARTH_FRESNEL_VERT = /* glsl */ `
  varying vec3 vNormalView;
  void main() {
    vNormalView = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const EARTH_FRESNEL_FRAG = /* glsl */ `
  varying vec3 vNormalView;
  uniform vec3 uSignal;
  uniform vec3 uInk;
  void main() {
    float rim = pow(1.0 - max(0.0, vNormalView.z), 3.1);
    vec3 col = mix(uInk, uSignal, 0.65);
    gl_FragColor = vec4(col, rim * 0.62);
  }
`;

// Rigel (β Orionis) engraved high-frequency stellar wind sphere shader
// Adapted from Koimsurai/sora-to-ki's horizontal-stroke Betelgeuse shader with sharper blue-supergiant turbulence & chromatic rim.
const RIGEL_SPHERE_VERT = /* glsl */ `
  varying vec3 vLocal;
  varying vec3 vNormalView;
  void main() {
    vLocal = normalize(position);
    vNormalView = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const RIGEL_SPHERE_FRAG = /* glsl */ `
  varying vec3 vLocal;
  varying vec3 vNormalView;
  uniform float uTime;
  uniform vec3 uGround;
  uniform vec3 uInk;
  uniform vec3 uSignal;
  uniform vec3 uDeepBlue;

  float hash31(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
  }

  float vnoise(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(hash31(i + vec3(0,0,0)), hash31(i + vec3(1,0,0)), f.x),
          mix(hash31(i + vec3(0,1,0)), hash31(i + vec3(1,1,0)), f.x), f.y),
      mix(mix(hash31(i + vec3(0,0,1)), hash31(i + vec3(1,0,1)), f.x),
          mix(hash31(i + vec3(0,1,1)), hash31(i + vec3(1,1,1)), f.x), f.y),
      f.z
    );
  }

  void main() {
    vec3 n = normalize(vLocal);
    float facing = max(0.0, vNormalView.z);
    float limb = pow(facing, 0.42);
    float edgeDispersion = pow(1.0 - facing, 2.4);

    // High-energy stellar convection & turbulent wind flow
    float n1 = vnoise(n * 2.8 + vec3(uTime * 0.16, -uTime * 0.08, uTime * 0.12));
    float n2 = vnoise(n * 7.5 - vec3(uTime * 0.35, uTime * 0.22, 0.0));
    float pulse = 0.94 + 0.06 * sin(uTime * 1.45);

    // Engraved horizontal wave rows (sharper frequency & amplitude than red supergiant)
    float rows = 30.0;
    float rowCoord = vNormalView.y * rows + (n1 - 0.5) * 3.1 + (n2 - 0.5) * 1.15;
    float distToLine = abs(fract(rowCoord) - 0.5);

    float tone = clamp(limb * (0.48 + 0.72 * n1) * (0.75 + 0.38 * n2) * pulse, 0.0, 1.0);
    float halfWidth = tone * 0.37;
    float aa = 0.06;
    float stroke = smoothstep(halfWidth + aa, halfWidth - aa, distToLine);

    // Crisp monochrome core ink + subtle cold blue dispersion (#60A5FA -> #002FA7) at limb
    vec3 starInk = mix(uInk, uSignal, clamp(edgeDispersion * 1.1 + n2 * 0.28, 0.0, 1.0));
    starInk = mix(starInk, uDeepBlue, smoothstep(0.55, 0.96, edgeDispersion) * 0.65);

    vec3 col = mix(uGround, starInk, stroke);
    gl_FragColor = vec4(col, 1.0);
  }
`;

// Outward-propagating concentric stellar wind wavefront halo for Rigel
const RIGEL_HALO_VERT = /* glsl */ `
  varying vec2 vPos;
  void main() {
    vPos = position.xy;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const RIGEL_HALO_FRAG = /* glsl */ `
  varying vec2 vPos;
  uniform float uTime;
  uniform vec3 uInk;
  uniform vec3 uSignal;
  uniform vec3 uDeepBlue;

  void main() {
    float r = length(vPos);
    if (r < 0.98 || r > 2.05) discard;

    // Outward-propagating concentric stellar wind wavefronts
    float fadeIn = smoothstep(0.99, 1.06, r);
    float fadeOut = smoothstep(2.02, 1.04, r);
    float wavePhase = r * 14.0 - uTime * 1.55;
    float ringStroke = smoothstep(0.32, 0.06, abs(fract(wavePhase) - 0.5));

    // Angular wind modulation
    float angle = atan(vPos.y, vPos.x);
    float windBreakup = 0.58 + 0.42 * sin(angle * 5.0 - uTime * 0.4 + r * 3.0) * cos(angle * 3.0 + r * 2.0);

    float alpha = fadeIn * fadeOut * ringStroke * windBreakup * 0.52;
    float outerMix = smoothstep(1.12, 1.85, r);
    vec3 col = mix(uInk, uSignal, smoothstep(1.0, 1.45, r));
    col = mix(col, uDeepBlue, outerMix * 0.55);

    gl_FragColor = vec4(col, alpha);
  }
`;

export function createCelestialScene(options: CelestialSceneOptions): CelestialSceneHandle | null {
  const { container, orbitCount, onProject } = options;

  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
  } catch {
    return null;
  }

  let width = Math.max(container.clientWidth, 320);
  let height = Math.max(container.clientHeight, 320);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  renderer.setPixelRatio(dpr);
  renderer.setSize(width, height);
  renderer.setClearColor(0x000000, 0);
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(26, width / height, 0.1, 100);
  camera.position.set(0, 0, 17.5);
  camera.lookAt(0, 0, 0);

  const disposables: Array<{ dispose: () => void }> = [];
  const track = <T extends { dispose: () => void }>(item: T): T => {
    disposables.push(item);
    return item;
  };

  let celestial: CelestialTheme = options.initialCelestial;
  let variant: ThemeVariant = options.initialVariant;
  let palette = paletteForVariant(variant);
  let hoveredIndex = -1;
  let paused = false;
  let pointerX = 0;
  let pointerY = 0;

  // Root system with roll + tilt matching sora-to-ki framing
  const systemRoot = new THREE.Group();
  systemRoot.rotation.z = SYSTEM_ROLL;
  const tiltedPlane = new THREE.Group();
  tiltedPlane.rotation.x = CAMERA_TILT;
  systemRoot.add(tiltedPlane);
  scene.add(systemRoot);

  // ── Subtle deep-space background dust (stronger in Rigel, faint in Earth) ──
  const starCount = 520;
  const starPositions = new Float32Array(starCount * 3);
  for (let i = 0; i < starCount; i++) {
    const r = 18 + Math.random() * 22;
    const th = Math.random() * Math.PI * 2;
    const ph = Math.acos(2 * Math.random() - 1);
    starPositions[i * 3] = r * Math.sin(ph) * Math.cos(th);
    starPositions[i * 3 + 1] = r * Math.cos(ph);
    starPositions[i * 3 + 2] = r * Math.sin(ph) * Math.sin(th) - 10;
  }
  const starGeo = track(new THREE.BufferGeometry());
  starGeo.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
  const starMat = track(
    new THREE.PointsMaterial({
      color: palette.ink,
      size: 0.08,
      transparent: true,
      opacity: palette.isDark ? 0.45 : 0.12,
      depthWrite: false,
    }),
  );
  const starField = new THREE.Points(starGeo, starMat);
  scene.add(starField);

  // ── EARTH BODY GROUP ──
  const earthGroup = new THREE.Group();
  const earthAxisGroup = new THREE.Group();
  earthAxisGroup.rotation.z = EARTH_OBLIQUITY; // 23.4° axial tilt
  earthGroup.add(earthAxisGroup);

  const earthCoreGeo = track(new THREE.SphereGeometry(0.992, 48, 36));
  const earthCoreMat = track(new THREE.MeshBasicMaterial({ color: palette.ground }));
  const earthCore = new THREE.Mesh(earthCoreGeo, earthCoreMat);
  earthAxisGroup.add(earthCore);

  const earthParticlesGeo = track(buildEarthParticleGeometry());
  const earthParticlesMat = track(
    new THREE.ShaderMaterial({
      vertexShader: EARTH_PARTICLES_VERT,
      fragmentShader: EARTH_PARTICLES_FRAG,
      uniforms: {
        uPixelRatio: { value: dpr },
        uInk: { value: palette.ink.clone() },
        uSignal: { value: palette.signal.clone() },
      },
      transparent: true,
      depthWrite: false,
    }),
  );
  const earthParticles = new THREE.Points(earthParticlesGeo, earthParticlesMat);
  earthAxisGroup.add(earthParticles);

  const graticuleGeo = track(buildGraticuleGeometry(1.004));
  const graticuleMat = track(
    new THREE.LineBasicMaterial({
      color: palette.ink,
      transparent: true,
      opacity: 0.13,
      depthWrite: false,
    }),
  );
  const earthGraticule = new THREE.LineSegments(graticuleGeo, graticuleMat);
  earthAxisGroup.add(earthGraticule);

  const fresnelGeo = track(new THREE.SphereGeometry(1.045, 48, 36));
  const fresnelMat = track(
    new THREE.ShaderMaterial({
      vertexShader: EARTH_FRESNEL_VERT,
      fragmentShader: EARTH_FRESNEL_FRAG,
      uniforms: {
        uInk: { value: palette.ink.clone() },
        uSignal: { value: palette.signal.clone() },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.FrontSide,
    }),
  );
  const earthAtmosphere = new THREE.Mesh(fresnelGeo, fresnelMat);
  earthGroup.add(earthAtmosphere);

  // Inner Moon companion orbit
  const moonOrbitGroup = new THREE.Group();
  moonOrbitGroup.rotation.z = THREE.MathUtils.degToRad(5.1);
  const moonLineGeo = track(new THREE.BufferGeometry().setFromPoints(buildCircleLinePoints(1.62, 96)));
  const moonLineMat = track(
    new THREE.LineBasicMaterial({
      color: palette.ink,
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
    }),
  );
  moonOrbitGroup.add(new THREE.Line(moonLineGeo, moonLineMat));
  const moonMeshGeo = track(new THREE.SphereGeometry(0.065, 16, 12));
  const moonMeshMat = track(new THREE.MeshBasicMaterial({ color: palette.signal }));
  const moonMesh = new THREE.Mesh(moonMeshGeo, moonMeshMat);
  moonOrbitGroup.add(moonMesh);
  earthGroup.add(moonOrbitGroup);

  tiltedPlane.add(earthGroup);

  // ── RIGEL BODY GROUP (β Orionis) ──
  const rigelGroup = new THREE.Group();
  const rigelGeo = track(new THREE.SphereGeometry(1.03, 72, 48));
  const rigelMat = track(
    new THREE.ShaderMaterial({
      vertexShader: RIGEL_SPHERE_VERT,
      fragmentShader: RIGEL_SPHERE_FRAG,
      uniforms: {
        uTime: { value: 0 },
        uGround: { value: palette.ground.clone() },
        uInk: { value: palette.ink.clone() },
        uSignal: { value: palette.signal.clone() },
        uDeepBlue: { value: palette.accentDeep.clone() },
      },
    }),
  );
  const rigelMesh = new THREE.Mesh(rigelGeo, rigelMat);
  rigelGroup.add(rigelMesh);

  // Concentric stellar-wind wavefront halo (mounted on systemRoot to face camera cleanly)
  const rigelHaloGeo = track(new THREE.PlaneGeometry(4.2, 4.2));
  const rigelHaloMat = track(
    new THREE.ShaderMaterial({
      vertexShader: RIGEL_HALO_VERT,
      fragmentShader: RIGEL_HALO_FRAG,
      uniforms: {
        uTime: { value: 0 },
        uInk: { value: palette.ink.clone() },
        uSignal: { value: palette.signal.clone() },
        uDeepBlue: { value: palette.accentDeep.clone() },
      },
      transparent: true,
      depthWrite: false,
    }),
  );
  const rigelHalo = new THREE.Mesh(rigelHaloGeo, rigelHaloMat);
  systemRoot.add(rigelHalo);

  // Close companion stars (Rigel B & C)
  const companionGeo = track(new THREE.SphereGeometry(0.042, 12, 10));
  const companionMat = track(new THREE.MeshBasicMaterial({ color: palette.signal }));
  const companionB = new THREE.Mesh(companionGeo, companionMat);
  const companionC = new THREE.Mesh(companionGeo, companionMat);
  rigelGroup.add(companionB, companionC);

  tiltedPlane.add(rigelGroup);

  // ── 5 OUTER NAVIGATION ORBITS & SATELLITE NODES ──
  const count = Math.min(orbitCount, ORBIT_RADII.length);
  const orbits: Array<{
    radius: number;
    phase: number;
    speed: number;
    solidLine: THREE.Line;
    solidMat: THREE.LineBasicMaterial;
    dashedLine: THREE.Line;
    dashedMat: THREE.LineDashedMaterial;
    satMesh: THREE.Mesh;
    satMat: THREE.MeshBasicMaterial;
    haloMesh: THREE.Mesh;
    haloMat: THREE.MeshBasicMaterial;
    glow: number;
  }> = [];

  const satGeo = track(new THREE.SphereGeometry(0.072, 16, 12));
  const satHaloGeo = track(new THREE.RingGeometry(0.11, 0.145, 24));

  for (let i = 0; i < count; i++) {
    const radius = ORBIT_RADII[i];
    const pts = buildCircleLinePoints(radius, 180);
    const lineGeo = track(new THREE.BufferGeometry().setFromPoints(pts));

    const solidMat = track(
      new THREE.LineBasicMaterial({
        color: palette.ink,
        transparent: true,
        opacity: 0.16,
        depthWrite: false,
      }),
    );
    const solidLine = new THREE.Line(lineGeo, solidMat);
    tiltedPlane.add(solidLine);

    const dashedGeo = track(new THREE.BufferGeometry().setFromPoints(pts));
    const dashedMat = track(
      new THREE.LineDashedMaterial({
        color: palette.ink,
        transparent: true,
        opacity: 0.22,
        dashSize: 0.08,
        gapSize: 0.11,
        depthWrite: false,
      }),
    );
    const dashedLine = new THREE.Line(dashedGeo, dashedMat);
    dashedLine.computeLineDistances();
    tiltedPlane.add(dashedLine);

    const satMat = track(new THREE.MeshBasicMaterial({ color: palette.ink }));
    const satMesh = new THREE.Mesh(satGeo, satMat);
    tiltedPlane.add(satMesh);

    const haloMat = track(
      new THREE.MeshBasicMaterial({
        color: palette.signal,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    const haloMesh = new THREE.Mesh(satHaloGeo, haloMat);
    tiltedPlane.add(haloMesh);

    orbits.push({
      radius,
      phase: 0.55 + i * 1.28,
      speed: 0.13 / Math.sqrt(radius),
      solidLine,
      solidMat,
      dashedLine,
      dashedMat,
      satMesh,
      satMat,
      haloMesh,
      haloMat,
      glow: 0,
    });
  }

  function applyThemeState() {
    palette = paletteForVariant(variant);
    const isRigel = celestial === 'rigel';

    earthGroup.visible = !isRigel;
    rigelGroup.visible = isRigel;
    rigelHalo.visible = isRigel;

    earthCoreMat.color.copy(palette.ground);
    earthParticlesMat.uniforms.uInk.value.copy(palette.ink);
    earthParticlesMat.uniforms.uSignal.value.copy(palette.signal);
    graticuleMat.color.copy(palette.ink);
    fresnelMat.uniforms.uInk.value.copy(palette.ink);
    fresnelMat.uniforms.uSignal.value.copy(palette.signal);
    moonLineMat.color.copy(palette.ink);
    moonMeshMat.color.copy(palette.signal);

    rigelMat.uniforms.uGround.value.copy(palette.ground);
    rigelMat.uniforms.uInk.value.copy(palette.ink);
    rigelMat.uniforms.uSignal.value.copy(palette.signal);
    rigelMat.uniforms.uDeepBlue.value.copy(palette.accentDeep);
    rigelHaloMat.uniforms.uInk.value.copy(palette.ink);
    rigelHaloMat.uniforms.uSignal.value.copy(palette.signal);
    rigelHaloMat.uniforms.uDeepBlue.value.copy(palette.accentDeep);
    companionMat.color.copy(palette.signal);

    starMat.color.copy(palette.ink);
    starMat.opacity = isRigel ? 0.45 : 0.1;

    for (const o of orbits) {
      o.solidLine.visible = !isRigel;
      o.dashedLine.visible = isRigel;
      o.solidMat.color.copy(palette.ink);
      o.dashedMat.color.copy(palette.ink);
      o.haloMat.color.copy(palette.signal);
    }
  }

  function updateResponsiveScale() {
    width = Math.max(container.clientWidth, 320);
    height = Math.max(container.clientHeight, 320);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height);
    const fit = Math.min(1.0, (width / height) * 0.72, 0.96);
    systemRoot.scale.setScalar(Math.max(0.56, fit));
  }

  applyThemeState();
  updateResponsiveScale();

  const onPointerMove = (e: PointerEvent) => {
    const rect = container.getBoundingClientRect();
    pointerX = ((e.clientX - rect.left) / Math.max(rect.width, 1) - 0.5) * 2;
    pointerY = ((e.clientY - rect.top) / Math.max(rect.height, 1) - 0.5) * 2;
  };
  window.addEventListener('pointermove', onPointerMove, { passive: true });

  const resizeObserver = new ResizeObserver(updateResponsiveScale);
  resizeObserver.observe(container);

  const worldVec = new THREE.Vector3();
  const colorMix = new THREE.Color();
  let rafId = 0;
  let lastTime = performance.now();
  let simTime = 0;
  let disposed = false;

  const animate = (now: number) => {
    if (disposed) return;
    rafId = requestAnimationFrame(animate);
    const dt = Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;

    if (paused) return;
    simTime += dt;

    // Gentle pointer parallax
    const targetRotX = CAMERA_TILT + pointerY * 0.045;
    const targetRotZ = SYSTEM_ROLL - pointerX * 0.035;
    tiltedPlane.rotation.x += (targetRotX - tiltedPlane.rotation.x) * 0.05;
    systemRoot.rotation.z += (targetRotZ - systemRoot.rotation.z) * 0.05;

    // Rotate Earth & Moon
    earthAxisGroup.rotation.y = simTime * 0.14;
    const moonAngle = simTime * 0.42;
    moonMesh.position.set(Math.cos(moonAngle) * 1.62, 0, Math.sin(moonAngle) * 1.62);

    // Animate Rigel shaders & companion stars
    rigelMat.uniforms.uTime.value = simTime;
    rigelHaloMat.uniforms.uTime.value = simTime;
    rigelMesh.rotation.y = simTime * 0.08;
    const bAng = simTime * 0.52;
    const cAng = -simTime * 0.34 + 2.1;
    companionB.position.set(Math.cos(bAng) * 1.48, 0.14 * Math.sin(bAng), Math.sin(bAng) * 1.48);
    companionC.position.set(Math.cos(cAng) * 1.82, -0.18 * Math.cos(cAng), Math.sin(cAng) * 1.82);

    // Subtle background drift
    starField.rotation.y = simTime * 0.008;

    // Update orbital satellites and project screen positions
    const projected: ProjectedNode[] = [];
    for (let i = 0; i < orbits.length; i++) {
      const o = orbits[i];
      const angle = o.phase + simTime * o.speed;
      const sx = Math.cos(angle) * o.radius;
      const sz = Math.sin(angle) * o.radius;
      o.satMesh.position.set(sx, 0, sz);
      o.haloMesh.position.set(sx, 0, sz);
      o.haloMesh.quaternion.copy(camera.quaternion);

      const targetGlow = hoveredIndex === i ? 1 : 0;
      o.glow += (targetGlow - o.glow) * Math.min(1, dt * 8);

      const baseOpacity = celestial === 'rigel' ? 0.2 : 0.15;
      o.solidMat.opacity = baseOpacity + o.glow * 0.42;
      o.dashedMat.opacity = baseOpacity + o.glow * 0.48;
      colorMix.copy(palette.ink).lerp(palette.signal, 0.35 + o.glow * 0.65);
      o.satMat.color.copy(colorMix);
      o.satMesh.scale.setScalar(1 + o.glow * 0.45);
      o.haloMat.opacity = o.glow * 0.65;

      o.satMesh.getWorldPosition(worldVec);
      worldVec.project(camera);
      const px = (worldVec.x * 0.5 + 0.5) * width;
      const py = (-worldVec.y * 0.5 + 0.5) * height;
      projected.push({
        x: px,
        y: py,
        visible: worldVec.z < 1,
        depth: worldVec.z,
      });
    }

    renderer.render(scene, camera);
    onProject?.(projected);
  };

  rafId = requestAnimationFrame(animate);

  return {
    setTheme(nextCelestial, nextVariant) {
      celestial = nextCelestial;
      variant = nextVariant;
      applyThemeState();
    },
    setHoverIndex(index) {
      hoveredIndex = index;
    },
    setPaused(nextPaused) {
      paused = nextPaused;
      if (!paused) lastTime = performance.now();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      window.removeEventListener('pointermove', onPointerMove);
      for (const item of disposables) item.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    },
  };
}
