/**
 * Works 3D Spiral Celestial Renderer
 *
 * Adapted from Koimsurai/sora-to-ki (https://github.com/Koimsurai/sora-to-ki)
 * Copyright (C) Koimsurai — Licensed under GNU AGPL-3.0-only (`src/components/about/worksSky.ts`).
 *
 * Modifications for XC.WIKI (AGPL-3.0-only):
 * - Integrated with XC.WIKI two-layer CSS palette (`--ink-rgb`, `--signal-rgb`, `--ground-rgb`)
 *   so Earth (Dawn / Sunset light) and Rigel (dark) switch cleanly in real time.
 * - Added C++ rocky-family mapping and interactive pinned/selected planet state so clicking a work
 *   keeps its 3D volumetric planet expanded while inspecting details or launching toolbar apps.
 */

const TAU = Math.PI * 2;

export interface SpiralPalette {
  inkRgb: string;
  signalRgb: string;
  groundRgb: string;
}

export interface WorkLanguageStat {
  name: string;
  bytes: number;
}

export interface WorkPlanetInput {
  id: string;
  name: string;
  commits: number;
  stars: number;
  year: number;
  languages: WorkLanguageStat[];
}

type Vec3 = [number, number, number];
type Family = 'gas' | 'rock' | 'ice' | 'other';

interface Moon {
  r: number;
  phase: number;
  speed: number;
  incl: number;
}

export interface PlanetBody {
  size: number;
  langs: [string, number][];
  span: number;
  tilt: number;
  roll: number;
  flat: number;
  rings: [number, number][];
  bands: { r: number; lang: string }[];
  density: (p: Vec3) => number;
  marks: Vec3[][];
  moons: Moon[];
  spinSpeed: number;
}

export interface PlacedPlanet {
  x: number;
  y: number;
  reach: number;
  appear: number;
}

const LIGHT: Vec3 = (() => {
  const v: Vec3 = [-0.55, 0.5, 0.67];
  const l = Math.hypot(...v);
  return [v[0] / l, v[1] / l, v[2] / l];
})();

const SPHERE: Vec3[] = Array.from({ length: 1400 }, (_, i) => {
  const y = 1 - (2 * (i + 0.5)) / 1400;
  const r = Math.sqrt(Math.max(0, 1 - y * y));
  const a = i * 2.399963229728653;
  return [Math.cos(a) * r, y, Math.sin(a) * r];
});

const DASH: Record<string, number[]> = {
  TypeScript: [],
  Rust: [4, 3],
  'C++': [6, 3],
  Python: [1, 3],
  JavaScript: [8, 3],
  CSS: [1, 1.8],
  Shell: [2, 5],
};

function hash(s: string): number {
  let x = 2166136261;
  for (let i = 0; i < s.length; i++) x = Math.imul(x ^ s.charCodeAt(i), 16777619);
  return (x >>> 0) / 4294967295;
}

function seeded(seed: number): () => number {
  let x = Math.floor(seed * 4294967295) >>> 0;
  return () => {
    x = (x + 0x6d2b79f5) >>> 0;
    let z = x;
    z = Math.imul(z ^ (z >>> 15), z | 1);
    z ^= z + Math.imul(z ^ (z >>> 7), z | 61);
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
  };
}

const dot3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const basis = (n: Vec3): [Vec3, Vec3] => {
  const u = norm(cross(n, Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
  return [u, cross(n, u)];
};
const randDir = (rnd: () => number): Vec3 => {
  const z = rnd() * 2 - 1;
  const a = rnd() * TAU;
  const r = Math.sqrt(Math.max(0, 1 - z * z));
  return [Math.cos(a) * r, z, Math.sin(a) * r];
};
const lonOf = (p: Vec3) => Math.atan2(p[2], p[0]);
const angle = (a: Vec3, b: Vec3) => Math.acos(Math.max(-1, Math.min(1, dot3(a, b))));

const latLine = (y0: number, wave = 0, k = 0, ph = 0): Vec3[] =>
  Array.from({ length: 73 }, (_, i) => {
    const a = (i / 72) * TAU;
    const y = Math.max(-0.98, Math.min(0.98, y0 + wave * Math.sin(k * a + ph)));
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    return [Math.cos(a) * r, y, Math.sin(a) * r];
  });

const lonLine = (phi: number): Vec3[] =>
  Array.from({ length: 33 }, (_, i) => {
    const th = -Math.PI / 2 + (Math.PI * i) / 32;
    return [Math.cos(th) * Math.cos(phi), Math.sin(th), Math.cos(th) * Math.sin(phi)];
  });

const ringOn = (c: Vec3, rho: number, wobble = 0, ph = 0): Vec3[] => {
  const [u, v] = basis(c);
  return Array.from({ length: 49 }, (_, i) => {
    const a = (i / 48) * TAU;
    const p = rho * (1 + wobble * Math.sin(5 * a + ph));
    const cs = Math.cos(p);
    const sn = Math.sin(p);
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    return norm([
      c[0] * cs + (u[0] * ca + v[0] * sa) * sn,
      c[1] * cs + (u[1] * ca + v[1] * sa) * sn,
      c[2] * cs + (u[2] * ca + v[2] * sa) * sn,
    ]);
  });
};

function familyOf(lang: string): Family {
  if (lang === 'TypeScript' || lang === 'JavaScript') return 'gas';
  if (lang === 'Rust' || lang === 'C++' || lang === 'C') return 'rock';
  if (lang === 'Python') return 'ice';
  return 'other';
}

function surfaceOf(family: Family, variant: number, commits: number, rnd: () => number) {
  const v = variant % 3;
  if (family === 'gas') {
    if (v === 1) {
      return {
        density: (p: Vec3) => 0.12 + 0.3 * Math.cos(Math.asin(p[1]) * 5),
        marks: [latLine(0.3), latLine(-0.24), latLine(0.66), latLine(-0.62)],
        flat: 0.1,
      };
    }
    const n = Math.max(3, Math.min(8, Math.round(Math.log2(commits + 1))));
    const edges = Array.from({ length: n }, (_, k) => -0.82 + (1.64 * (k + 0.5 + (rnd() - 0.5) * 0.45)) / n);
    if (v === 2) {
      const ph = rnd() * TAU;
      const k = 3 + Math.floor(rnd() * 3);
      const wav = (p: Vec3, e: number) => e + 0.07 * Math.sin(k * lonOf(p) + ph + e * 9);
      return {
        density: (p: Vec3) => (edges.filter((e) => p[1] > wav(p, e)).length % 2 ? 0.42 : -0.3),
        marks: edges.map((e) => latLine(e, 0.07, k, ph + e * 9)),
        flat: 0.05,
      };
    }
    const lon = rnd() * TAU;
    const storm = norm([Math.cos(lon), -0.42, Math.sin(lon)]);
    return {
      density: (p: Vec3) => {
        const d = angle(p, storm);
        if (d < 0.12) return -0.6;
        if (d < 0.2) return 0.7;
        return edges.filter((e) => p[1] > e).length % 2 ? 0.4 : -0.28;
      },
      marks: [...edges.slice(0, 6).map((e) => latLine(e)), ringOn(storm, 0.2, 0.05)],
      flat: 0.07,
    };
  }
  if (family === 'rock') {
    const craters = Array.from({ length: 5 + Math.round(Math.log2(commits + 1)) }, () => ({
      c: randDir(rnd),
      r: 0.18 + rnd() * 0.22,
    }));
    return {
      density: (p: Vec3) => {
        for (const k of craters) {
          const d = angle(p, k.c);
          if (d < k.r * 0.72) return -0.7;
          if (d < k.r) return 0.45;
        }
        return 0.08;
      },
      marks: [...craters]
        .sort((a, b) => b.r - a.r)
        .slice(0, 6)
        .map((k) => ringOn(k.c, k.r * 0.85, 0.08)),
    };
  }
  if (family === 'ice') {
    const cracks = Array.from({ length: 3 }, () => randDir(rnd));
    return {
      density: (p: Vec3) => {
        if (Math.abs(p[1]) > 0.72) return 0.75;
        for (const n of cracks) if (Math.abs(dot3(p, n)) < 0.035) return 0.9;
        return -0.32;
      },
      marks: [latLine(0.72), latLine(-0.72), ...cracks.map((n) => ringOn(n, Math.PI / 2, 0.03))],
    };
  }
  const m = 4 + Math.floor(rnd() * 4);
  return {
    density: (p: Vec3) => (Math.abs(Math.sin(lonOf(p) * (m / 2))) < 0.14 ? 0.8 : -0.42),
    marks: Array.from({ length: m }, (_, k) => lonLine((k * TAU) / m)),
  };
}

export function buildWorkBodies(works: WorkPlanetInput[]): PlanetBody[] {
  const seen = new Map<Family, number>();
  return works.map((w) => {
    const total = w.languages.reduce((acc, l) => acc + l.bytes, 0) || 1;
    const list = w.languages
      .map((l) => [l.name, l.bytes / total] as [string, number])
      .filter(([, share]) => share >= 0.05)
      .sort((a, b) => b[1] - a[1]);
    if (!list.length) list.push(['TypeScript', 1]);

    const fam = familyOf(list[0][0]);
    const variant = seen.get(fam) ?? 0;
    seen.set(fam, variant + 1);

    const seed = hash(w.name);
    const rnd = seeded(seed);
    const size = Math.min(1, Math.max(0.46, 0.44 + 0.16 * Math.log10(total / 1e4)));
    const surface = surfaceOf(fam, variant, w.commits, rnd);

    const rings: [number, number][] = [];
    const bands: { r: number; lang: string }[] = [];
    if (list.length >= 2) {
      let r = 1.32;
      list.slice(1).forEach(([lang, share], k) => {
        const width = 0.22 + share * 0.95;
        const lines = Math.max(2, Math.round(width / 0.085));
        const gap = lines >= 4 && rnd() < 0.7 ? Math.floor(lines * (0.45 + rnd() * 0.3)) : -1;
        for (let j = 0; j < lines; j++) {
          if (j === gap) continue;
          rings.push([
            r + (j / lines) * width,
            0.22 + 0.42 * Math.sin((j / Math.max(1, lines - 1)) * Math.PI) * (1 - k * 0.18),
          ]);
        }
        bands.push({ r: r + width / 2, lang });
        r += width + 0.14;
      });
    }

    const outer = rings.length ? (rings.at(-1)?.[0] ?? 1) : 1;
    const moonCount = Math.min(4, Math.max(1, Math.ceil(Math.log2(w.stars + 1) / 2)));
    const moons: Moon[] = Array.from({ length: moonCount }, (_, k) => {
      const r = outer + 0.42 + k * 0.4;
      return {
        r,
        phase: seed * TAU + k * 2.1,
        speed: 0.52 / Math.pow(r, 1.5),
        incl: (rnd() - 0.5) * (k === 0 ? 0.28 : 0.85),
      };
    });

    const ageYears = Math.max(0, new Date().getFullYear() - w.year);
    return {
      size,
      langs: list,
      span: Math.max(outer, moons.at(-1)?.r ?? 1),
      tilt: 0.2 + rnd() * 0.45,
      roll: (rnd() - 0.5) * 0.5,
      flat: surface.flat ?? 0,
      rings,
      bands,
      density: surface.density,
      marks: surface.marks,
      moons,
      spinSpeed: 0.07 + 0.18 * Math.exp(-ageYears / 2),
    };
  });
}

const rotWith =
  (tilt: number, roll: number) =>
  (x0: number, y0: number, z0: number, spin: number): Vec3 => {
    let x = x0;
    let y = y0;
    let z = z0;
    const cs = Math.cos(spin);
    const sn = Math.sin(spin);
    [x, z] = [x * cs + z * sn, -x * sn + z * cs];
    const ct = Math.cos(tilt);
    const st = Math.sin(tilt);
    [y, z] = [y * ct - z * st, y * st + z * ct];
    const cr = Math.cos(roll);
    const sr = Math.sin(roll);
    [x, y] = [x * cr - y * sr, x * sr + y * cr];
    return [x, y, z];
  };

const litVal = (x: number, y: number, z: number) => Math.max(0, x * LIGHT[0] + y * LIGHT[1] + z * LIGHT[2]);

const moonAt = (m: Moon, t: number, pace: number): Vec3 => {
  const a = m.phase + t * m.speed * pace;
  const s = Math.sin(a) * m.r;
  return [Math.cos(a) * m.r, s * Math.sin(m.incl), s * Math.cos(m.incl)];
};

const GLYPH_PACE = 2.4;
const STEP = 1.45;
const AHEAD = 2.1;
const INCLINE = 0.48;
const PEN_TAIL = 0.95;

export function spiralFrameOf(w: number, h: number) {
  if (w >= h) {
    const rx = Math.min(w * 0.39, (h * 0.38) / INCLINE);
    return { cx: w * 0.5, cy: h * 0.52, rx, ry: rx * INCLINE };
  }
  const ry = Math.min(h * 0.33, (w * 0.44) / INCLINE);
  return { cx: w * 0.5, cy: h * 0.54, rx: ry * INCLINE, ry };
}

function glyphRadius(b: PlanetBody, unit: number) {
  return (9 + 12 * (b.size - 0.42)) * Math.max(0.85, Math.min(1.25, unit / 860));
}

function drawVolumetricBody(
  ctx: CanvasRenderingContext2D,
  pal: SpiralPalette,
  cx: number,
  cy: number,
  S: number,
  b: PlanetBody,
  spin: number,
  t: number,
  dim: number,
) {
  const R = rotWith(b.tilt, b.roll);
  const drawRings = (front: boolean) => {
    for (const [r, a] of b.rings) {
      ctx.strokeStyle = `rgba(${pal.inkRgb}, ${(a * dim).toFixed(3)})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      let pen = false;
      for (let i = 0; i <= 144; i++) {
        const th = (i / 144) * TAU;
        const [x, y, z] = R(Math.cos(th) * r, 0, Math.sin(th) * r, 0);
        if (z >= 0 !== front || (z < 0 && x * x + y * y < 1)) {
          pen = false;
          continue;
        }
        if (pen) ctx.lineTo(cx + x * S, cy - y * S);
        else ctx.moveTo(cx + x * S, cy - y * S);
        pen = true;
      }
      ctx.stroke();
    }
  };
  const drawMoons = (front: boolean) => {
    b.moons.forEach((m, k) => {
      const [x, y, z] = R(...moonAt(m, t, 1), 0);
      if (z >= 0 !== front || (z < 0 && x * x + y * y < 1)) return;
      const px = cx + x * S;
      const py = cy - y * S;
      if (k === 0) {
        const glow = ctx.createRadialGradient(px, py, 0, px, py, 12);
        glow.addColorStop(0, `rgba(${pal.signalRgb}, 0.58)`);
        glow.addColorStop(1, `rgba(${pal.signalRgb}, 0)`);
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(px, py, 12, 0, TAU);
        ctx.fill();
        ctx.fillStyle = `rgb(${pal.signalRgb})`;
      } else {
        ctx.fillStyle = `rgba(${pal.inkRgb}, ${(0.85 * dim).toFixed(3)})`;
      }
      ctx.beginPath();
      ctx.arc(px, py, Math.max(1.8, S * 0.055), 0, TAU);
      ctx.fill();
    });
  };

  drawRings(false);
  drawMoons(false);

  // Depth-occluding core disk matching --ground
  ctx.fillStyle = `rgba(${pal.groundRgb}, ${(0.92 * dim).toFixed(3)})`;
  ctx.beginPath();
  ctx.arc(cx, cy, S, 0, TAU);
  ctx.fill();

  ctx.strokeStyle = `rgba(${pal.signalRgb}, ${(0.28 * dim).toFixed(3)})`;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(cx, cy, S, 0, TAU);
  ctx.stroke();

  const dotScale = Math.min(1, S / 66) * 0.55 + 0.45;
  const squash = 1 - b.flat;
  for (let i = 0; i < SPHERE.length; i++) {
    const p = SPHERE[i];
    const [x, y, z] = R(p[0], p[1] * squash, p[2], spin);
    if (z <= 0) continue;
    const l = litVal(x, y, z);
    if ((i * 0.618034) % 1 > (0.24 + l * 0.85) * (1 + 1.35 * b.density(p))) continue;
    const size = (0.85 + l * 1.45) * dotScale;
    ctx.fillStyle = `rgba(${pal.inkRgb}, ${((0.32 + l * 0.68) * dim).toFixed(3)})`;
    ctx.fillRect(cx + x * S - size / 2, cy - y * S - size / 2, size, size);
  }

  drawRings(true);
  drawMoons(true);
}

function drawGlyph(
  ctx: CanvasRenderingContext2D,
  pal: SpiralPalette,
  x: number,
  y: number,
  rc: number,
  b: PlanetBody,
  spin: number,
  t: number,
  alpha: number,
  lit: boolean,
) {
  const outer = rc * b.span;
  if (alpha <= 0.01) return outer;
  const R = rotWith(b.tilt, b.roll);
  const hidden = (px: number, py: number, pz: number) => pz < 0 && px * px + py * py < 1;
  ctx.lineWidth = 1;

  const bands = (front: boolean) => {
    for (const { r, lang } of b.bands) {
      ctx.setLineDash(DASH[lang] ?? [2, 2]);
      ctx.strokeStyle = `rgba(${pal.inkRgb}, ${((front ? 0.58 : 0.28) * alpha).toFixed(3)})`;
      ctx.beginPath();
      let pen = false;
      for (let i = 0; i <= 88; i++) {
        const th = (i / 88) * TAU;
        const [px, py, pz] = R(Math.cos(th) * r, 0, Math.sin(th) * r, 0);
        if (pz >= 0 !== front || hidden(px, py, pz)) {
          pen = false;
          continue;
        }
        if (pen) ctx.lineTo(x + px * rc, y - py * rc);
        else ctx.moveTo(x + px * rc, y - py * rc);
        pen = true;
      }
      ctx.stroke();
    }
    ctx.setLineDash([]);
  };

  const moons = (front: boolean) => {
    b.moons.forEach((m, k) => {
      const [px, py, pz] = R(...moonAt(m, t, GLYPH_PACE), 0);
      if (pz >= 0 !== front || hidden(px, py, pz)) return;
      const isSignal = lit && k === 0;
      ctx.fillStyle = isSignal
        ? `rgba(${pal.signalRgb}, ${alpha.toFixed(3)})`
        : `rgba(${pal.inkRgb}, ${(0.8 * alpha).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(x + px * rc, y - py * rc, isSignal ? 2.4 : 1.5, 0, TAU);
      ctx.fill();
    });
  };

  bands(false);
  moons(false);

  ctx.fillStyle = `rgba(${pal.groundRgb}, ${alpha.toFixed(3)})`;
  ctx.beginPath();
  ctx.arc(x, y, rc, 0, TAU);
  ctx.fill();

  ctx.strokeStyle = lit
    ? `rgba(${pal.signalRgb}, ${(0.95 * alpha).toFixed(3)})`
    : `rgba(${pal.inkRgb}, ${(0.78 * alpha).toFixed(3)})`;
  ctx.stroke();

  ctx.strokeStyle = `rgba(${pal.inkRgb}, ${(0.48 * alpha).toFixed(3)})`;
  const squash = 1 - b.flat;
  for (const curve of b.marks) {
    ctx.beginPath();
    let pen = false;
    for (const p of curve) {
      const [px, py, pz] = R(p[0], p[1] * squash, p[2], spin);
      if (pz <= 0.04) {
        pen = false;
        continue;
      }
      if (pen) ctx.lineTo(x + px * rc, y - py * rc);
      else ctx.moveTo(x + px * rc, y - py * rc);
      pen = true;
    }
    ctx.stroke();
  }

  bands(true);
  moons(true);
  return outer;
}

const smooth = (a: number, b: number, x: number) => {
  const k = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return k * k * (3 - 2 * k);
};

export function createWorksSpiral(bodies: PlanetBody[]) {
  const n = bodies.length;
  const tLast = Math.max(0, n - 1) * STEP;
  const newest = Math.max(0, n - 1);
  const open = bodies.map(() => 0);

  const flow = Array.from({ length: 280 }, () => ({
    th: Math.random() * (tLast + AHEAD),
    off: (Math.random() - 0.5) * 2,
    j: Math.random(),
  }));

  const placer = (w: number, h: number, t: number) => {
    const { cx, cy, rx, ry } = spiralFrameOf(w, h);
    const spin = t * 0.026;
    return (th: number, off = 0): [number, number] => {
      const r = 0.14 + (0.86 * th) / Math.max(1, tLast + AHEAD);
      const a = th + spin;
      return [cx + Math.cos(a) * (r * rx + off), cy + Math.sin(a) * (r * ry + off * 0.8)];
    };
  };

  const moonOf = (i: number, w: number, h: number, t: number): [number, number] => {
    const [x, y] = placer(w, h, t)(Math.max(0, i) * STEP);
    const b = bodies[i];
    if (!b?.moons.length) return [x, y];
    const rc = glyphRadius(b, Math.min(w, h));
    const [px, py] = rotWith(b.tilt, b.roll)(...moonAt(b.moons[0], t, GLYPH_PACE), 0);
    return [x + px * rc, y - py * rc];
  };

  const positions = (w: number, h: number, t: number) => {
    const P = placer(w, h, t);
    return bodies.map((_, i) => P(i * STEP));
  };

  function draw(
    ctx: CanvasRenderingContext2D,
    pal: SpiralPalette,
    f: { w: number; h: number; t: number; dt: number; active: number; grow: number; settle: number },
  ): PlacedPlanet[] {
    const { w, h, t, dt, active, grow, settle } = f;
    ctx.clearRect(0, 0, w, h);
    const P = placer(w, h, t);
    const reach = tLast * grow;

    // Drawn trajectory curve
    if (reach > 0) {
      ctx.strokeStyle = `rgba(${pal.inkRgb}, 0.25)`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let k = 0; k <= 360; k++) {
        const [x, y] = P((k / 360) * reach);
        if (k) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
      }
      ctx.stroke();
    }

    // Future dotted extension beyond newest project
    if (grow >= 1) {
      for (let th = tLast; th < tLast + AHEAD; th += 0.04) {
        const [x, y] = P(th);
        const alpha = 0.22 * (1 - (th - tLast) / AHEAD);
        ctx.fillStyle = `rgba(${pal.inkRgb}, ${alpha.toFixed(3)})`;
        ctx.fillRect(x, y, 1.5, 1.5);
      }
    }

    // Flowing cosmic dust along the spiral
    for (const p of flow) {
      if (dt > 0) p.th += dt * (0.12 + 0.1 * p.j);
      if (p.th > tLast + AHEAD) p.th = Math.random() * 0.35;
      if (p.th > reach + 0.35) continue;
      const [x, y] = P(p.th, p.off * 8);
      const alpha = 0.14 + 0.32 * p.j * (1 - p.th / (tLast + AHEAD));
      ctx.fillStyle = `rgba(${pal.inkRgb}, ${alpha.toFixed(3)})`;
      ctx.fillRect(x, y, 1.5, 1.5);
    }

    // Glowing signal pen drawing out the spiral on entry
    const pen = grow < 1 ? 1 : 1 - settle;
    if (grow > 0 && pen > 0) {
      const tail = Math.max(0, reach - PEN_TAIL);
      for (let k = 1; k <= 28; k++) {
        const [x0, y0] = P(tail + ((k - 1) / 28) * (reach - tail));
        const [x1, y1] = P(tail + (k / 28) * (reach - tail));
        ctx.strokeStyle = `rgba(${pal.signalRgb}, ${(0.62 * Math.pow(k / 28, 2) * pen).toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      }
      const land = smooth(0.88, 1, grow);
      const [sx, sy] = P(reach);
      const [mx, my] = moonOf(newest, w, h, t);
      const px = sx + (mx - sx) * land;
      const py = sy + (my - sy) * land;
      const glow = ctx.createRadialGradient(px, py, 0, px, py, 14);
      glow.addColorStop(0, `rgba(${pal.signalRgb}, ${(0.65 * pen).toFixed(3)})`);
      glow.addColorStop(1, `rgba(${pal.signalRgb}, 0)`);
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(px, py, 14, 0, TAU);
      ctx.fill();
      ctx.fillStyle = `rgba(${pal.signalRgb}, ${pen.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(px, py, 2.8 - 0.5 * land, 0, TAU);
      ctx.fill();
    }

    const unit = Math.min(w, h);
    return bodies.map((b, i) => {
      const [x, y] = P(i * STEP);
      const appear = Math.min(1, Math.max(0, (reach - i * STEP) / 0.55 + 1));
      const on = i === active;
      const lit = on || (active < 0 && i === newest && grow >= 1);
      open[i] = dt < 0 ? (on ? 1 : 0) : open[i] + ((on ? 1 : 0) - open[i]) * Math.min(1, dt * 7.5);
      const k = open[i] * open[i] * (3 - 2 * open[i]);
      const rc = glyphRadius(b, unit);
      const spin = t * b.spinSpeed * 2.2 + i;

      const gr = drawGlyph(ctx, pal, x, y, rc, b, spin, t, (1 - k) * (active < 0 || on ? 1 : 0.48) * appear, lit);
      const full = Math.min(unit * 0.068 * (0.62 + b.size), (unit * 0.105) / b.span);
      const S = rc + (full - rc) * k;
      if (k > 0.02) drawVolumetricBody(ctx, pal, x, y, S, b, spin, t, k);

      return { x, y, reach: Math.max(gr + 8, S * b.span * k) + 14, appear };
    });
  }

  return { draw, positions, newest };
}
