const WGS84_A = 6378137.0;
const WGS84_F = 1 / 298.257223563;
const WGS84_E2 = WGS84_F * (2 - WGS84_F);
const DEG_TO_RAD = Math.PI / 180;

export interface EnuOrigin {
  latitude: number;
  longitude: number;
  altitude: number;
  ecefX: number;
  ecefY: number;
  ecefZ: number;
}

export interface EnuPoint {
  east: number;
  north: number;
  up: number;
}

/**
 * Converts geodetic WGS-84 coordinates (deg, deg, m) to ECEF (meters) in float64.
 */
export function wgs84ToEcef(
  latitudeDeg: number,
  longitudeDeg: number,
  altitudeM: number,
): [number, number, number] {
  const lat = latitudeDeg * DEG_TO_RAD;
  const lon = longitudeDeg * DEG_TO_RAD;
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const sinLon = Math.sin(lon);
  const cosLon = Math.cos(lon);

  const n = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);
  const alt = Number.isFinite(altitudeM) ? altitudeM : 0;

  const x = (n + alt) * cosLat * cosLon;
  const y = (n + alt) * cosLat * sinLon;
  const z = (n * (1 - WGS84_E2) + alt) * sinLat;
  return [x, y, z];
}

/**
 * Anchors a local ENU tangent plane on the first valid RTK fix and projects subsequent
 * WGS-84 coordinates in float64 before returning small local (east, north, up) meter offsets.
 * This keeps Float32Array WebGL buffers centered near (0,0,0) with sub-millimeter precision.
 */
export class GeoEnuProjector {
  private origin: EnuOrigin | null = null;
  private sinLat0 = 0;
  private cosLat0 = 1;
  private sinLon0 = 0;
  private cosLon0 = 1;

  get hasOrigin(): boolean {
    return this.origin !== null;
  }

  getOrigin(): EnuOrigin | null {
    return this.origin ? { ...this.origin } : null;
  }

  reset(): void {
    this.origin = null;
    this.sinLat0 = 0;
    this.cosLat0 = 1;
    this.sinLon0 = 0;
    this.cosLon0 = 1;
  }

  setOrigin(latitudeDeg: number, longitudeDeg: number, altitudeM: number): EnuOrigin {
    if (
      !Number.isFinite(latitudeDeg) ||
      !Number.isFinite(longitudeDeg) ||
      latitudeDeg < -90 ||
      latitudeDeg > 90 ||
      longitudeDeg < -180 ||
      longitudeDeg > 180
    ) {
      throw new Error(`Invalid WGS-84 origin: (${latitudeDeg}, ${longitudeDeg})`);
    }
    const alt = Number.isFinite(altitudeM) ? altitudeM : 0;
    const [ecefX, ecefY, ecefZ] = wgs84ToEcef(latitudeDeg, longitudeDeg, alt);

    const lat0 = latitudeDeg * DEG_TO_RAD;
    const lon0 = longitudeDeg * DEG_TO_RAD;
    this.sinLat0 = Math.sin(lat0);
    this.cosLat0 = Math.cos(lat0);
    this.sinLon0 = Math.sin(lon0);
    this.cosLon0 = Math.cos(lon0);

    this.origin = {
      latitude: latitudeDeg,
      longitude: longitudeDeg,
      altitude: alt,
      ecefX,
      ecefY,
      ecefZ,
    };
    return { ...this.origin };
  }

  project(latitudeDeg: number, longitudeDeg: number, altitudeM: number): EnuPoint {
    if (!this.origin) {
      this.setOrigin(latitudeDeg, longitudeDeg, altitudeM);
      return { east: 0, north: 0, up: 0 };
    }

    const [x, y, z] = wgs84ToEcef(latitudeDeg, longitudeDeg, altitudeM);
    const dx = x - this.origin.ecefX;
    const dy = y - this.origin.ecefY;
    const dz = z - this.origin.ecefZ;

    const east = -this.sinLon0 * dx + this.cosLon0 * dy;
    const north =
      -this.sinLat0 * this.cosLon0 * dx -
      this.sinLat0 * this.sinLon0 * dy +
      this.cosLat0 * dz;
    const up =
      this.cosLat0 * this.cosLon0 * dx +
      this.cosLat0 * this.sinLon0 * dy +
      this.sinLat0 * dz;

    return { east, north, up };
  }
}
