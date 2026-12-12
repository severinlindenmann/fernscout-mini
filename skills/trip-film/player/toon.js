// The "toon" look: a bright cartoon globe in the spirit of the Snapchat map. Built on the free OpenFreeMap
// vector tiles (OpenMapTiles layers) with our own colours, soft relief from the AWS terrain tiles, 3D buildings
// up close, and puffy clouds that drift over the globe (moved every frame, so they are part of the film).
function toonStyle(DEM, OMT) {
  const name = ['coalesce', ['get', 'name:de'], ['get', 'name']];
  const cover = (cls, color, extra = {}) => ({ id: 'lc-' + cls, type: 'fill', source: 'omt', 'source-layer': 'landcover',
    filter: ['==', ['get', 'class'], cls], paint: { 'fill-color': color, 'fill-antialias': false, ...extra } });
  return {
    version: 8, glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    sources: { omt: OMT, dem: DEM, clouds: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } } },
    layers: [
      { id: 'land', type: 'background', paint: { 'background-color': '#8fdc6a' } },
      cover('farmland', '#b6e884'), cover('grass', '#a4e27a'), cover('wood', '#4fbf5c'), cover('wetland', '#7fd6a8'),
      cover('sand', '#ffe7a3'), cover('rock', '#d9d3c2'), cover('ice', '#ffffff'),
      { id: 'urban', type: 'fill', source: 'omt', 'source-layer': 'landuse', filter: ['in', ['get', 'class'], ['literal', ['residential', 'suburb', 'neighbourhood', 'commercial', 'industrial']]],
        paint: { 'fill-color': '#fff1c9', 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 6, 0, 9, .85] } },
      { id: 'park', type: 'fill', source: 'omt', 'source-layer': 'park', paint: { 'fill-color': '#6fd25e', 'fill-opacity': .8 } },
      { id: 'relief', type: 'hillshade', source: 'dem',
        paint: { 'hillshade-exaggeration': .75, 'hillshade-shadow-color': '#2a7a55', 'hillshade-highlight-color': '#fffbe3', 'hillshade-accent-color': '#2f6b4c' } },
      // cartoon coast: a pale copy of the water shifted up a little gives every shore a light rim (a line on the
      // water polygons would also trace the tile edges)
      { id: 'foam', type: 'fill', source: 'omt', 'source-layer': 'water', paint: { 'fill-color': '#e9fbff', 'fill-translate': [0, -3] } },
      { id: 'water', type: 'fill', source: 'omt', 'source-layer': 'water', paint: { 'fill-color': '#27b4f5' } },
      { id: 'river', type: 'line', source: 'omt', 'source-layer': 'waterway', minzoom: 7, paint: { 'line-color': '#27b4f5', 'line-width': 2 } },
      { id: 'border', type: 'line', source: 'omt', 'source-layer': 'boundary', filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1]],
        paint: { 'line-color': '#ffffff', 'line-width': 2, 'line-opacity': .8, 'line-dasharray': [2, 1.5] } },
      { id: 'road-case', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 8,
        filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary', 'secondary']]], layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#d9c9a3', 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 2.5, 14, 12] } },
      { id: 'road', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 8,
        filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary', 'secondary']]], layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 1.2, 14, 8] } },
      { id: 'houses', type: 'fill-extrusion', source: 'omt', 'source-layer': 'building', minzoom: 13,
        paint: { 'fill-extrusion-color': ['interpolate', ['linear'], ['coalesce', ['get', 'render_height'], 6], 0, '#fff4dc', 40, '#ffc7d9'],
          'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 6], 'fill-extrusion-opacity': .95 } },
      { id: 'cloud-shadow', type: 'fill', source: 'clouds', paint: { 'fill-color': '#0d3b66', 'fill-translate': [10, 14],
        'fill-opacity': ['interpolate', ['linear'], ['zoom'], 1, .18, 3, .14, 4.2, 0] } },
      { id: 'cloud-base', type: 'fill', source: 'clouds', paint: { 'fill-color': '#d6ecff', 'fill-translate': [0, 4],
        'fill-opacity': ['interpolate', ['linear'], ['zoom'], 1, 1, 3, 1, 4.2, 0] } },
      { id: 'cloud', type: 'fill', source: 'clouds', paint: { 'fill-color': '#ffffff',
        'fill-opacity': ['interpolate', ['linear'], ['zoom'], 1, 1, 3, 1, 4.2, 0] } },
      { id: 'country', type: 'symbol', source: 'omt', 'source-layer': 'place', filter: ['==', ['get', 'class'], 'country'], maxzoom: 6,
        layout: { 'text-field': name, 'text-font': ['Noto Sans Bold'], 'text-size': 15, 'text-max-width': 8 },
        paint: { 'text-color': '#ffffff', 'text-halo-color': '#2a6a3c', 'text-halo-width': 2.2 } },
      { id: 'city', type: 'symbol', source: 'omt', 'source-layer': 'place', filter: ['all', ['==', ['get', 'class'], 'city'], ['<=', ['coalesce', ['get', 'rank'], 9], 4]], minzoom: 6.5,
        layout: { 'text-field': name, 'text-font': ['Noto Sans Bold'], 'text-size': 15, 'text-padding': 24 },
        paint: { 'text-color': '#1d2633', 'text-halo-color': '#ffffff', 'text-halo-width': 2 } },
    ],
  };
}

// cloud banks: a few puffs each, seeded so every render is the same; they drift east as the film plays
let CLOUDS;
function addClouds(map) {
  let s = 11;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  CLOUDS = Array.from({ length: 70 }, () => {
    const lng = rnd() * 360 - 180, lat = (rnd() * 2 - 1) * 62, n = 4 + Math.floor(rnd() * 4), size = 1.6 + rnd() * 2.4;
    return { lng, lat, speed: 1.2 + rnd() * 1.6,
      puffs: Array.from({ length: n }, (_, i) => ({ dx: (i - (n - 1) / 2) * size * .9 + (rnd() - .5) * size * .4,
        dy: (rnd() - .4) * size * .5, r: size * (.6 + rnd() * .5) * (1 - Math.abs(i - (n - 1) / 2) / n * .6) })) };
  });
}
function moveClouds(map, t) {
  const features = [];
  for (const c of CLOUDS) {
    const lng0 = c.lng + c.speed * t;
    for (const p of c.puffs) {
      const lat = c.lat + p.dy, k = 1 / Math.cos(lat * Math.PI / 180), ring = [];
      for (let a = 0; a <= 24; a++) {
        const w = a / 24 * 2 * Math.PI;
        ring.push([lng0 + p.dx * k + Math.cos(w) * p.r * k, lat + Math.sin(w) * p.r]);
      }
      features.push({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } });
    }
  }
  map.getSource('clouds').setData({ type: 'FeatureCollection', features });
}
