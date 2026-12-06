/**
 * Minimal ambient types for the two `d3-geo` projections B1813's sketch map
 * variants use.
 *
 * `d3-geo` ships no `.d.ts` and `@types/d3-geo` is not installed — AGENTS.md
 * asks for the smallest implementation that satisfies the task, and this
 * file is that: the handful of methods `plan.ts`'s `chooseGeoProjection` and
 * `fitGeoProjection` actually call, not the whole library's surface.
 */
declare module "d3-geo" {
  export interface GeoProjection {
    (point: [number, number]): [number, number] | null;
    /**
     * B2217. Both projections `chooseGeoProjection` ever returns
     * (`geoAzimuthalEqualArea`, `geoConicEqualArea`) are analytically
     * invertible at runtime — `d3-geo` ships the method, this ambient file
     * simply had never needed to say so before the relief layer had to turn a
     * map pixel back into a lat/lng to sample a hillshade raster.
     */
    invert(point: [number, number]): [number, number] | null;
    scale(k: number): this;
    translate(point: [number, number]): this;
    rotate(angles: [number, number] | [number, number, number]): this;
    center(point: [number, number]): this;
  }

  export interface GeoConicProjection extends GeoProjection {
    parallels(points: [number, number]): this;
  }

  export function geoAzimuthalEqualArea(): GeoProjection;
  export function geoConicEqualArea(): GeoConicProjection;
}
