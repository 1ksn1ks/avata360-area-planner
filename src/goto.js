// "Go to a place": read what the user pasted and say where it is.
// Understands decimal coordinates (45.69194, 15.51981), degrees/minutes/seconds
// (45°41'31"N 15°31'11"E), Google plus codes, full (8FQQMGR9+QW) or short with
// a town (MGR9+QW Dol), and Google Maps links. Anything else is an address,
// which main.js looks up online (OpenStreetMap Nominatim).
//
// Plus codes are Google's open format (Open Location Code, Apache-2.0 spec);
// the few functions needed here are written out below, no library.

const ALPHABET = '23456789CFGHJMPQRVWX';
const SEP_POS = 8; // the '+' comes after 8 characters in a full code
const PAIR_LEN = 10; // 5 lat/lon pairs, then grid digits
const LAT_PREC = 8000 * 5 ** 5; // 1/units per degree at 15 digits
const LNG_PREC = 8000 * 4 ** 5;

// ---------- plus codes ----------

/** True for a well-formed plus code, full or short. */
export function isValidCode(code) {
  if (typeof code !== 'string') return false;
  code = code.toUpperCase();
  const sep = code.indexOf('+');
  if (sep < 0 || sep !== code.lastIndexOf('+') || sep > SEP_POS || sep % 2 === 1) return false;
  const pad = code.indexOf('0');
  if (pad >= 0) {
    if (sep < SEP_POS || pad === 0) return false; // padding only in full codes
    const run = code.slice(pad, sep);
    if (!/^0+$/.test(run) || run.length % 2 === 1 || pad % 2 === 1) return false;
    if (code.length > sep + 1) return false; // nothing after '+' when padded
  }
  if (code.length - sep - 1 === 1) return false; // one character after '+' is not allowed
  for (const ch of code.replace('+', '').replace(/0+/, '')) if (!ALPHABET.includes(ch)) return false;
  return true;
}

export function isFullCode(code) {
  if (!isValidCode(code)) return false;
  code = code.toUpperCase();
  if (code.indexOf('+') !== SEP_POS) return false;
  if (ALPHABET.indexOf(code[0]) * 20 >= 180) return false; // latitude past the pole
  if (code.length > 1 && ALPHABET.indexOf(code[1]) * 20 >= 360) return false;
  return true;
}

export function isShortCode(code) {
  return isValidCode(code) && code.indexOf('+') < SEP_POS;
}

/** The centre and size (degrees) of a full code's cell. */
export function decodeCode(code) {
  if (!isFullCode(code)) throw new Error('Not a full plus code: ' + code);
  const digits = code.toUpperCase().replace('+', '').replace(/0+$/, '');
  let lat = -90, lon = -180, latSize = 20, lonSize = 20;
  const pairs = Math.min(digits.length, PAIR_LEN);
  for (let i = 0; i < pairs; i += 2) {
    if (i > 0) { latSize /= 20; lonSize /= 20; }
    lat += ALPHABET.indexOf(digits[i]) * latSize;
    lon += ALPHABET.indexOf(digits[i + 1]) * lonSize;
  }
  for (let i = PAIR_LEN; i < digits.length; i++) {
    latSize /= 5; lonSize /= 4;
    const d = ALPHABET.indexOf(digits[i]);
    lat += Math.floor(d / 4) * latSize;
    lon += (d % 4) * lonSize;
  }
  return { lat: lat + latSize / 2, lon: lon + lonSize / 2, latSize, lonSize };
}

/** The plus code of a point (length 10 = about 14 m, 11 = about 3 m). */
export function encodeCode(lat, lon, length = 10) {
  if (length < 2 || (length < PAIR_LEN && length % 2 === 1)) throw new Error('Bad code length');
  lat = Math.min(90, Math.max(-90, lat));
  lon = ((((lon + 180) % 360) + 360) % 360) - 180;
  let latVal = Math.floor(Number((lat * LAT_PREC).toFixed(6))) + 90 * LAT_PREC;
  let lngVal = Math.floor(Number((lon * LNG_PREC).toFixed(6))) + 180 * LNG_PREC;
  if (latVal >= 180 * LAT_PREC) latVal = 180 * LAT_PREC - 1; // the north pole goes in the top cell
  let code = '';
  if (length > PAIR_LEN) {
    for (let i = 0; i < 5; i++) {
      code = ALPHABET[(latVal % 5) * 4 + (lngVal % 4)] + code;
      latVal = Math.floor(latVal / 5);
      lngVal = Math.floor(lngVal / 4);
    }
  } else {
    latVal = Math.floor(latVal / 5 ** 5);
    lngVal = Math.floor(lngVal / 4 ** 5);
  }
  for (let i = 0; i < 5; i++) {
    code = ALPHABET[latVal % 20] + ALPHABET[lngVal % 20] + code;
    latVal = Math.floor(latVal / 20);
    lngVal = Math.floor(lngVal / 20);
  }
  code = code.slice(0, SEP_POS) + '+' + code.slice(SEP_POS);
  if (length >= SEP_POS) return code.slice(0, length + 1);
  return code.slice(0, length) + '0'.repeat(SEP_POS - length) + '+';
}

/**
 * A short code (MGR9+QW) is only unique within about 50 km: give the full
 * code of the cell nearest a reference point (a town, or the map's centre).
 */
export function recoverNearest(short, refLat, refLon) {
  if (!isShortCode(short)) {
    if (isFullCode(short)) return short.toUpperCase();
    throw new Error('Not a plus code: ' + short);
  }
  short = short.toUpperCase();
  refLat = Math.min(90, Math.max(-90, refLat));
  refLon = ((((refLon + 180) % 360) + 360) % 360) - 180;
  const padLen = SEP_POS - short.indexOf('+');
  const res = 20 ** (2 - padLen / 2);
  const half = res / 2;
  const full = encodeCode(refLat, refLon).slice(0, padLen) + short;
  const c = decodeCode(full);
  let { lat, lon } = c;
  if (refLat + half < lat && lat - res >= -90) lat -= res;
  else if (refLat - half > lat && lat + res <= 90) lat += res;
  if (refLon + half < lon) lon -= res;
  else if (refLon - half > lon) lon += res;
  return encodeCode(lat, lon, full.replace('+', '').length);
}

// ---------- coordinates ----------

const HEMI = 'NSEW';
const NUM = '-?\\d+(?:\\.\\d+)?';
const U = '(?:\\d+(?:\\.\\d+)?)';
// one coordinate: a number, optionally with ° ' " parts, and a hemisphere letter before or after
const COMP_TAIL = new RegExp(`(${NUM})(?:\\s*°\\s*(?:(${U})\\s*'\\s*)?(?:(${U})\\s*"\\s*)?)?(?:\\s*([NSEW])(?![a-z]))?`, 'gi');
const COMP_HEAD = new RegExp(`([NSEW])\\s*(${NUM})(?:\\s*°\\s*(?:(${U})\\s*'\\s*)?(?:(${U})\\s*"\\s*)?)?`, 'gi');

function tidy(s) {
  return s
    .replace(/[″”“]|''/g, '"')
    .replace(/[′’‘`´]/g, "'")
    .replace(/[º˚]/g, '°')
    .replace(/[−–]/g, '-')
    .replace(/\b(?:lat(?:itude)?|lon(?:gitude)?|lng)\s*[:=]?/gi, ' ')
    .trim();
}

/** Decimal commas: "45,6919; 15,5198" or "45,6919 15,5198". */
function decimalCommas(s) {
  if (s.includes(';')) return s.replace(/(\d),(\d)/g, '$1.$2').replace(/;/g, ' , ');
  const m = s.match(/^\s*(-?\d+),(\d+)\s*(?:,\s+|\s+)\s*(-?\d+),(\d+)\s*$/);
  if (m) return `${m[1]}.${m[2]}, ${m[3]}.${m[4]}`;
  return s;
}

function toDeg(deg, min, sec, hemi) {
  let v = Math.abs(parseFloat(deg)) + (min ? parseFloat(min) / 60 : 0) + (sec ? parseFloat(sec) / 3600 : 0);
  if (min && parseFloat(min) >= 60) return NaN;
  if (sec && parseFloat(sec) >= 60) return NaN;
  const neg = String(deg).trim().startsWith('-') || (hemi && 'SW'.includes(hemi.toUpperCase()));
  return neg ? -v : v;
}

/** { lat, lon } from a coordinate pair, or null. */
export function parseCoords(text) {
  let s = decimalCommas(tidy(text));
  const head = /^[NSEW]\s*-?\d/i.test(s);
  const re = head ? COMP_HEAD : COMP_TAIL;
  re.lastIndex = 0;
  const comps = [];
  let rest = s;
  for (const m of s.matchAll(re)) {
    const [whole, a, b, c, d] = m;
    const hemi = head ? a : d;
    const deg = head ? b : a;
    const min = head ? c : b;
    const sec = head ? d : c;
    comps.push({ v: toDeg(deg, min, sec, hemi), hemi: hemi ? hemi.toUpperCase() : null });
    rest = rest.replace(whole, ' ');
  }
  if (comps.length !== 2 || /[^\s,;/()]/.test(rest)) return null;
  if (comps.some((c) => !Number.isFinite(c.v))) return null;
  let [p, q] = comps;
  const isLat = (c) => c.hemi === 'N' || c.hemi === 'S';
  const isLon = (c) => c.hemi === 'E' || c.hemi === 'W';
  if (p.hemi && q.hemi) {
    if (isLon(p) && isLat(q)) [p, q] = [q, p];
    else if (!(isLat(p) && isLon(q))) return null; // two latitudes or two longitudes
  } else if (p.hemi || q.hemi) {
    if (isLon(p) || isLat(q)) [p, q] = [q, p];
  } else if (Math.abs(p.v) > 90 && Math.abs(q.v) <= 90) [p, q] = [q, p]; // "15.52, 45.69": lon first
  const lat = p.v, lon = q.v;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon };
}

// ---------- links ----------

/** A point from a Google Maps (or OpenStreetMap, Apple) link, or what the link searches for. */
function fromLink(text) {
  if (!/^https?:\/\//i.test(text) && !/^(?:www\.)?(?:google\.|maps\.)/i.test(text)) return null;
  if (/goo\.gl\//i.test(text)) {
    return { kind: 'error', message: 'Short Google links (maps.app.goo.gl) can’t be opened from a web page. Open it in Google Maps, then copy the coordinates or the plus code instead.' };
  }
  let s = text;
  try { s = decodeURIComponent(text.replace(/\+/g, ' ')); } catch { /* keep the raw text */ }
  // the place itself (!3d lat !4d lon), before the view centre (@lat,lon)
  const pin = s.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/);
  if (pin) return { kind: 'point', lat: +pin[1], lon: +pin[2], how: 'Google Maps link' };
  // ?q=… / ?query=… / ?ll=… / ?mlat=…&mlon=…
  const param = (name) => {
    const m = s.match(new RegExp(`[?&#]${name}=([^&#]*)`, 'i'));
    return m ? m[1].trim() : null;
  };
  const mlat = param('mlat'), mlon = param('mlon');
  if (mlat && mlon) return { kind: 'point', lat: +mlat, lon: +mlon, how: 'map link' };
  for (const name of ['q', 'query', 'll', 'destination', 'daddr', 'center']) {
    const v = param(name);
    if (v) return { kind: 'query', text: v };
  }
  const at = s.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
  if (at) return { kind: 'point', lat: +at[1], lon: +at[2], how: 'Google Maps link (map centre)' };
  const osm = s.match(/#map=\d+(?:\.\d+)?\/(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)/);
  if (osm) return { kind: 'point', lat: +osm[1], lon: +osm[2], how: 'map link' };
  const place = s.match(/\/maps\/(?:place|search)\/([^/@?]+)/i);
  if (place) return { kind: 'query', text: place[1] };
  return { kind: 'error', message: 'This link has no place in it that I can read. Copy the coordinates or the plus code instead.' };
}

const CODE_RE = /(?:^|[\s,(])([23456789CFGHJMPQRVWX]{2,8}0*\+[23456789CFGHJMPQRVWX]*)(?=$|[\s,)])/i;

/**
 * What the text is:
 *  { kind: 'point', lat, lon, how, code? }   ready to go
 *  { kind: 'short', code, locality }        a short plus code: needs a town or the map centre
 *  { kind: 'address', text }                 look it up online
 *  { kind: 'error', message }
 */
export function parsePlace(input) {
  let text = String(input || '').trim();
  if (!text) return { kind: 'error', message: 'Paste coordinates, a plus code or an address.' };
  const link = fromLink(text);
  if (link) {
    if (link.kind !== 'query') return link;
    text = link.text;
  }
  const coords = parseCoords(text);
  if (coords) return { kind: 'point', ...coords, how: 'coordinates' };
  const m = text.match(CODE_RE);
  if (m && isValidCode(m[1])) {
    const code = m[1].toUpperCase();
    const locality = (text.slice(0, m.index) + ' ' + text.slice(m.index + m[0].length)).replace(/^[\s,]+|[\s,]+$/g, '').replace(/\s+/g, ' ');
    if (isFullCode(code)) {
      const c = decodeCode(code);
      return { kind: 'point', lat: c.lat, lon: c.lon, how: 'plus code', code };
    }
    if (isShortCode(code)) return { kind: 'short', code, locality };
  }
  return { kind: 'address', text };
}

/** Ways to search for an address, most exact first: "Dol 2, 10454, Dol" → also "10454, Dol", then "Dol". */
export function addressTries(text) {
  const parts = text.split(',').map((p) => p.trim()).filter(Boolean);
  const out = [parts.join(', ')];
  for (let i = 1; i < parts.length; i++) out.push(parts.slice(i).join(', '));
  return [...new Set(out)].filter(Boolean);
}
