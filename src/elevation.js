// Ground height from the free AWS Terrain Tiles (Terrarium PNG encoding).
// Zoom 15 is about 3–5 m per pixel; the data under it is coarser in most of
// Europe (roughly 30 m), so expect a few metres of error. That is fine for a
// 15 m street pass, not for skimming the ground.
const URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const Z = 15;
const MAX_TILES = 64;
const cache = new Map(); // "x/y" -> Promise<Float32Array | null>

async function decode(blob) {
  const bmp = await createImageBitmap(blob);
  const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(256, 256) : Object.assign(document.createElement('canvas'), { width: 256, height: 256 });
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  const px = ctx.getImageData(0, 0, 256, 256).data;
  const out = new Float32Array(256 * 256);
  for (let i = 0; i < out.length; i++) out[i] = px[i * 4] * 256 + px[i * 4 + 1] + px[i * 4 + 2] / 256 - 32768;
  return out;
}

function getTile(x, y) {
  const key = `${x}/${y}`;
  if (!cache.has(key)) {
    const p = fetch(URL.replace('{z}', Z).replace('{x}', x).replace('{y}', y))
      .then((r) => (r.ok ? r.blob() : null))
      .then((b) => (b ? decode(b) : null))
      .catch(() => null);
    cache.set(key, p);
  }
  return cache.get(key);
}

const n = 2 ** Z;
const fx = (lon) => ((lon + 180) / 360) * n;
const fy = (lat) => {
  const r = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
};

/**
 * Load ground heights for a box plus some single points (e.g. the take-off
 * spot), then return a synchronous (lat, lon) => metres function (null where
 * no data loaded).
 */
export async function loadGround(box, points = []) {
  const keys = new Set();
  for (let x = Math.floor(fx(box.west)); x <= Math.floor(fx(box.east)); x++) {
    for (let y = Math.floor(fy(box.north)); y <= Math.floor(fy(box.south)); y++) keys.add(`${x}/${y}`);
  }
  for (const p of points) keys.add(`${Math.floor(fx(p.lon))}/${Math.floor(fy(p.lat))}`);
  if (keys.size > MAX_TILES) throw new Error('Too much ground to load for this tile.');
  const tiles = new Map();
  await Promise.all([...keys].map(async (k) => {
    const [x, y] = k.split('/').map(Number);
    tiles.set(k, await getTile(x, y));
  }));
  const at = (px, py) => {
    const tx = Math.floor(px / 256);
    const ty = Math.floor(py / 256);
    const t = tiles.get(`${tx}/${ty}`);
    if (!t) return null;
    const ix = Math.min(255, Math.max(0, Math.floor(px - tx * 256)));
    const iy = Math.min(255, Math.max(0, Math.floor(py - ty * 256)));
    return t[iy * 256 + ix];
  };
  return (lat, lon) => {
    // bilinear between pixel centres
    const px = fx(lon) * 256 - 0.5;
    const py = fy(lat) * 256 - 0.5;
    const x0 = Math.floor(px);
    const y0 = Math.floor(py);
    const tx = px - x0;
    const ty = py - y0;
    const v00 = at(x0, y0);
    const v10 = at(x0 + 1, y0);
    const v01 = at(x0, y0 + 1);
    const v11 = at(x0 + 1, y0 + 1);
    if ([v00, v10, v01, v11].some((v) => v === null)) return v00;
    return v00 * (1 - tx) * (1 - ty) + v10 * tx * (1 - ty) + v01 * (1 - tx) * ty + v11 * tx * ty;
  };
}
