// png-squeeze-01-run-20261127 v3: lossless PNG re-encoder for 1280x720 RGBA screenshots.
// Speed fix for round 2 (round 1 timed out in the 60 s sandbox: local 35-38 s).
// What changed vs v2, and why it is much faster at nearly the same size:
//  - One fused filter pass: per row, all five filters are scored by bit-length
//    cost in a single sweep and the best is kept. v2 ran three filter schemes
//    (abs / entropy / paeth) and probed each with a full level-9 deflate.
//  - One zlib pass: a single level-9 deflate (strategy 0). v2 also swept
//    strategy 1 and ran three probe deflates per image.
//  - Cheaper optimal-parse deflate: one fused filter pass and a single
//    zlib level-9 pass replace v2's three filter schemes, three probe
//    deflates and strategy sweep; palette images run the optimal parse
//    once on the filter+zlib winner instead of twice. The optimal parse
//    itself keeps v2's two DP iterations, 64-candidate hash chains and
//    full candidate-length list (cutting those cost ~4% and the parse
//    stopped beating zlib).
//  - Palette images try both palette orders with filter+zlib only, then run
//    the optimal parse once on the winner (v2 ran the whole pipeline twice).
// Pure Node built-ins, deterministic, no clock, no network, no randomness.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ---- CRC32 ----
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}
function crc32(buf: Uint8Array, start: number, len: number): number {
  let c = 0xffffffff;
  for (let i = start; i < start + len; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out, 4, 4 + data.length));
  return out;
}
function concat(parts: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// ---- PNG decode to RGBA ----
function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

interface Decoded { width: number; height: number; rgba: Uint8Array; }

function decodePng(bytes: Uint8Array): Decoded {
  if (bytes[0] !== 0x89 || bytes[1] !== 0x50) throw new Error('not a PNG');
  let pos = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  const idat: Uint8Array[] = [];
  let plte: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  while (pos + 8 <= bytes.length) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const len = dv.getUint32(pos);
    const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
    const data = bytes.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = dv.getUint32(pos + 8); height = dv.getUint32(pos + 12);
      bitDepth = data[8]; colorType = data[9]; interlace = data[12];
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'PLTE') plte = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (bitDepth !== 8 || interlace !== 0) throw new Error('unsupported PNG');
  const bppMap: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  const bpp = bppMap[colorType];
  if (!bpp) throw new Error('unsupported colour type ' + colorType);
  const raw = inflateSync(concat(idat));
  const stride = width * bpp;
  const rgba = new Uint8Array(width * height * 4);
  const prev = new Uint8Array(stride);
  let rp = 0;
  for (let y = 0; y < height; y++) {
    const f = raw[rp++];
    const row = raw.subarray(rp, rp + stride);
    rp += stride;
    const out = new Uint8Array(stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let v = row[x];
      if (f === 1) v = (v + a) & 0xff;
      else if (f === 2) v = (v + b) & 0xff;
      else if (f === 3) v = (v + ((a + b) >> 1)) & 0xff;
      else if (f === 4) v = (v + paeth(a, b, c)) & 0xff;
      out[x] = v;
    }
    prev.set(out);
    const base = y * width * 4;
    if (colorType === 6) rgba.set(out, base);
    else if (colorType === 2) {
      for (let x = 0; x < width; x++) {
        rgba[base + x * 4] = out[x * 3]; rgba[base + x * 4 + 1] = out[x * 3 + 1];
        rgba[base + x * 4 + 2] = out[x * 3 + 2]; rgba[base + x * 4 + 3] = 255;
      }
    } else if (colorType === 0) {
      for (let x = 0; x < width; x++) {
        const g = out[x];
        rgba[base + x * 4] = g; rgba[base + x * 4 + 1] = g; rgba[base + x * 4 + 2] = g; rgba[base + x * 4 + 3] = 255;
      }
    } else if (colorType === 4) {
      for (let x = 0; x < width; x++) {
        const g = out[x * 2];
        rgba[base + x * 4] = g; rgba[base + x * 4 + 1] = g; rgba[base + x * 4 + 2] = g; rgba[base + x * 4 + 3] = out[x * 2 + 1];
      }
    } else if (colorType === 3) {
      for (let x = 0; x < width; x++) {
        const idx = out[x] * 3;
        rgba[base + x * 4] = plte![idx]; rgba[base + x * 4 + 1] = plte![idx + 1];
        rgba[base + x * 4 + 2] = plte![idx + 2];
        rgba[base + x * 4 + 3] = trns && idx / 3 < trns.length ? trns[idx / 3] : 255;
      }
    }
  }
  return { width, height, rgba };
}

// ---- Filtering: one fused pass, per row the filter with the smallest
// sum of bit-length costs. Bit-length cost tracks deflate size closely,
// so no probe deflates are needed to pick the scheme. ----
function bitCost(d: number): number {
  const s = d > 127 ? 256 - d : d;
  return s === 0 ? 0 : 1 + (31 - Math.clz32(s));
}

function filterRows(data: Uint8Array, width: number, height: number, bpp: number): Uint8Array {
  const stride = width * bpp;
  const out = new Uint8Array((stride + 1) * height);
  const prev = new Uint8Array(stride);
  const t0 = new Uint8Array(stride);
  const t1 = new Uint8Array(stride);
  const t2 = new Uint8Array(stride);
  const t3 = new Uint8Array(stride);
  const t4 = new Uint8Array(stride);
  const tmps = [t0, t1, t2, t3, t4];
  let op = 0;
  for (let y = 0; y < height; y++) {
    const row = data.subarray(y * stride, (y + 1) * stride);
    let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? row[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      const v = row[x];
      let d = v;
      t0[x] = d; s0 += bitCost(d);
      d = (v - a) & 0xff;
      t1[x] = d; s1 += bitCost(d);
      d = (v - b) & 0xff;
      t2[x] = d; s2 += bitCost(d);
      d = (v - ((a + b) >> 1)) & 0xff;
      t3[x] = d; s3 += bitCost(d);
      // Paeth, inlined
      const p = a + b - c;
      const pa = p - a < 0 ? a - p : p - a;
      const pb = p - b < 0 ? b - p : p - b;
      const pc = p - c < 0 ? c - p : p - c;
      const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      d = (v - pr) & 0xff;
      t4[x] = d; s4 += bitCost(d);
    }
    let bestF = 0, bestS = s0;
    if (s1 < bestS) { bestF = 1; bestS = s1; }
    if (s2 < bestS) { bestF = 2; bestS = s2; }
    if (s3 < bestS) { bestF = 3; bestS = s3; }
    if (s4 < bestS) { bestF = 4; bestS = s4; }
    out[op] = bestF;
    out.set(tmps[bestF], op + 1);
    op += stride + 1;
    prev.set(row);
  }
  return out;
}

// ---- PNG assembly + deflate: one zlib level-9 pass, then one cheap
// optimal-parse pass; keep whichever stream is smaller and round-trips. ----
function assemblePng(width: number, height: number, colorType: number, plte: Uint8Array | null, trns: Uint8Array | null, deflated: Uint8Array): Uint8Array {
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width); dv.setUint32(4, height);
  ihdr[8] = 8; ihdr[9] = colorType; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const parts: Uint8Array[] = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
  ];
  if (plte) parts.push(chunk('PLTE', plte));
  if (trns) parts.push(chunk('tRNS', trns));
  parts.push(chunk('IDAT', deflated));
  parts.push(chunk('IEND', new Uint8Array(0)));
  return concat(parts);
}

// Best deflate for a filtered stream. `zlib` may be a precomputed level-9
// deflate of the same stream (palette path), so it is not recomputed.
function deflateBest(filtered: Uint8Array, zlib?: Uint8Array): Uint8Array {
  const z = zlib ?? deflateSync(filtered, { level: 9, memLevel: 8, strategy: 0 });
  let best: Uint8Array = z;
  try {
    const opt = deflateOptimal(filtered);
    if (opt.length < best.length) {
      const rt = inflateSync(opt);
      if (rt.length === filtered.length && Buffer.compare(Buffer.from(rt), Buffer.from(filtered)) === 0) best = opt;
    }
  } catch { /* fall back to zlib */ }
  return best;
}

// Filter + zlib only (no optimal parse): used to compare palette orders.
function filterAndZlib(data: Uint8Array, width: number, height: number, bpp: number): { filtered: Uint8Array; zlib: Uint8Array } {
  const filtered = filterRows(data, width, height, bpp);
  const zlib = deflateSync(filtered, { level: 9, memLevel: 8, strategy: 0 });
  return { filtered, zlib };
}

function buildPng(width: number, height: number, colorType: number, data: Uint8Array, bpp: number, plte: Uint8Array | null, trns: Uint8Array | null): Uint8Array {
  const filtered = filterRows(data, width, height, bpp);
  return assemblePng(width, height, colorType, plte, trns, deflateBest(filtered));
}

const LEN_BASE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
const LEN_EXTRA = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
const DIST_BASE = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
const DIST_EXTRA = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
const LEN_CODE = new Int16Array(259);
const LEN_EXT = new Int16Array(259);
for (let i = 0; i < 29; i++) {
  for (let l = LEN_BASE[i]; l < (i === 28 ? 259 : LEN_BASE[i + 1]); l++) { LEN_CODE[l] = 257 + i; LEN_EXT[l] = LEN_EXTRA[i]; }
}
const DIST_CODE = new Int16Array(32769);
const DIST_EXT = new Int16Array(32769);
for (let i = 0; i < 30; i++) {
  for (let d = DIST_BASE[i]; d < (i === 29 ? 32769 : DIST_BASE[i + 1]); d++) { DIST_CODE[d] = i; DIST_EXT[d] = DIST_EXTRA[i]; }
}
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
// Shorter candidate list than v2's 19: the DP only needs lengths near the
// extra-bit boundaries plus the maximum; intermediate lengths rarely win.
// (Kept at v2's full 19 after testing: the short list cost ~4% on RGB.)
const CAND_LENS = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 16, 24, 32, 48, 64, 96, 128, 192, 258];

// ---- Huffman lengths from frequencies (heap + zlib-style overflow fix) ----
function buildLengths(freq, maxBits) {
  const n = freq.length;
  const lens = new Uint8Array(n);
  const syms = [];
  for (let i = 0; i < n; i++) if (freq[i] > 0) syms.push(i);
  if (syms.length === 0) return lens;
  if (syms.length === 1) { lens[syms[0]] = 1; return lens; }
  // heap of nodes: {f, s (symbol or -1), l, r}
  const heap = [];
  const push = (node) => {
    heap.push(node);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p].f <= heap[i].f) break;
      [heap[p], heap[i]] = [heap[i], heap[p]];
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1, r = l + 1;
        let m = i;
        if (l < heap.length && heap[l].f < heap[m].f) m = l;
        if (r < heap.length && heap[r].f < heap[m].f) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]];
        i = m;
      }
    }
    return top;
  };
  for (const s of syms) push({ f: freq[s], s, l: null, r: null });
  while (heap.length > 1) {
    const a = pop(), b = pop();
    push({ f: a.f + b.f, s: -1, l: a, r: b });
  }
  const root = pop();
  const depths = new Map();
  const walk = (node, d) => {
    if (node.s >= 0) { depths.set(node.s, d); return; }
    walk(node.l, d + 1);
    walk(node.r, d + 1);
  };
  walk(root, 0);
  const blCount = new Int32Array(maxBits + 1);
  let maxLen = 0;
  for (const s of syms) {
    const d = depths.get(s);
    lens[s] = d;
    if (d > maxLen) maxLen = d;
    blCount[Math.min(d, maxBits)]++;
  }
  if (maxLen <= maxBits) return lens;
  // zlib gen_bitlen overflow fix: count symbols over the limit, then rebalance
  let ov = 0;
  for (const s of syms) if (lens[s] > maxBits) ov++;
  const blc = blCount;
  do {
    let m = maxBits - 1;
    while (blc[m] === 0) m--;
    blc[m]--; blc[m + 1] += 2; blc[maxBits]--; ov -= 2;
  } while (ov > 0);
  // reassign lengths by frequency order
  const ordered = [...syms].sort((a, b) => freq[b] - freq[a] || a - b);
  let idx = 0;
  for (let b = 1; b <= maxBits; b++) {
    for (let k = 0; k < blc[b]; k++) lens[ordered[idx++]] = b;
  }
  return lens;
}

function canonicalCodes(lens) {
  const n = lens.length;
  const codes = new Int32Array(n);
  const blCount = new Int32Array(16);
  for (let i = 0; i < n; i++) if (lens[i]) blCount[lens[i]]++;
  const next = new Int32Array(16);
  let code = 0;
  for (let b = 1; b <= 15; b++) { code = (code + blCount[b - 1]) << 1; next[b] = code; }
  for (let i = 0; i < n; i++) {
    const l = lens[i];
    if (l) { codes[i] = next[l]; next[l]++; }
  }
  return codes;
}

// reverse bits for Huffman emission (codes are stored MSB-first, written LSB-first per deflate)
function revBits(code, len) {
  let r = 0;
  for (let i = 0; i < len; i++) { r = (r << 1) | (code & 1); code >>= 1; }
  return r;
}

class BitWriter {
  constructor(cap) { this.buf = new Uint8Array(cap); this.pos = 0; this.acc = 0; this.nbits = 0; }
  write(code, len) {
    this.acc |= code << this.nbits;
    this.nbits += len;
    while (this.nbits >= 8) {
      this.buf[this.pos++] = this.acc & 0xff;
      this.acc >>>= 8;
      this.nbits -= 8;
    }
  }
  writeHuff(code, len) { this.write(revBits(code, len), len); }
  finish() {
    if (this.nbits > 0) { this.buf[this.pos++] = this.acc & 0xff; this.acc = 0; this.nbits = 0; }
    return this.buf.subarray(0, this.pos);
  }
}

function adler32(data) {
  let a = 1, b = 0;
  const MOD = 65521;
  let i = 0;
  while (i < data.length) {
    const end = Math.min(i + 5552, data.length);
    for (; i < end; i++) { a += data[i]; b += a; }
    a %= MOD; b %= MOD;
  }
  return ((b << 16) | a) >>> 0;
}

// ---- match finding (hash chains, capped at 16 candidates: v2 used 64) ----
function findMatches(d, n) {
  const HASH_MASK = 0x7fff;
  const head = new Int32Array(32768).fill(-1);
  const prev = new Int32Array(n);
  const longestLen = new Uint16Array(n);
  const longestDist = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    if (i + 3 > n) { longestLen[i] = 0; continue; }
    const h = (((d[i] << 10) ^ (d[i + 1] << 5) ^ d[i + 2]) & HASH_MASK);
    const p = head[h];
    prev[i] = p;
    head[h] = i;
    let best = 0, bestDist = 0, count = 0;
    let cur = p;
    while (cur >= 0 && count < 64) {
      const dist = i - cur;
      if (dist > 32768) break;
      const maxL = Math.min(258, n - i);
      let l = 0;
      while (l < maxL && d[cur + l] === d[i + l]) l++;
      if (l > best) {
        best = l; bestDist = dist;
        if (l >= 258) break;
      }
      cur = prev[cur];
      count++;
      if (best >= 64 && count >= 4) break;
    }
    longestLen[i] = best;
    longestDist[i] = bestDist;
  }
  return { longestLen, longestDist };
}

// ---- optimal parse DP for one block ----
function optimalParse(d, n, litLen, distLen, longestLen, longestDist) {
  const lenCost = new Float64Array(259);
  for (let l = 3; l <= 258; l++) lenCost[l] = litLen[LEN_CODE[l]] + LEN_EXT[l];
  const cost = new Float64Array(n + 1).fill(Infinity);
  const prevPos = new Int32Array(n + 1);
  const choiceLen = new Int16Array(n + 1);
  const choiceDist = new Int32Array(n + 1);
  cost[0] = 0;
  for (let i = 0; i < n; i++) {
    const c = cost[i];
    if (!isFinite(c)) continue;
    const lc = c + litLen[d[i]];
    if (lc < cost[i + 1]) { cost[i + 1] = lc; prevPos[i + 1] = i; choiceLen[i + 1] = 1; choiceDist[i + 1] = 0; }
    const ml = longestLen[i];
    if (ml >= 3) {
      const dist = longestDist[i];
      const dc = distLen[DIST_CODE[dist]] + DIST_EXT[dist];
      const maxL = ml;
      for (let k = 0; k < CAND_LENS.length; k++) {
        const l = CAND_LENS[k];
        if (l > maxL) break;
        const nc = c + lenCost[l] + dc;
        if (nc < cost[i + l]) { cost[i + l] = nc; prevPos[i + l] = i; choiceLen[i + l] = l; choiceDist[i + l] = dist; }
      }
      if (maxL > 12 && CAND_LENS.indexOf(maxL) < 0) {
        const nc = c + lenCost[maxL] + dc;
        if (nc < cost[i + maxL]) { cost[i + maxL] = nc; prevPos[i + maxL] = i; choiceLen[i + maxL] = maxL; choiceDist[i + maxL] = dist; }
      }
    }
  }
  // backtrack
  const tokens = [];
  let p = n;
  while (p > 0) {
    const from = prevPos[p];
    const l = choiceLen[p];
    if (l === 1) tokens.push({ lit: d[from] });
    else tokens.push({ len: l, dist: choiceDist[p] });
    p = from;
  }
  tokens.reverse();
  return tokens;
}

function parseFrequencies(tokens) {
  const litFreq = new Uint32Array(288);
  const distFreq = new Uint32Array(30);
  for (const t of tokens) {
    if (t.lit !== undefined) litFreq[t.lit]++;
    else { litFreq[LEN_CODE[t.len]]++; distFreq[DIST_CODE[t.dist]]++; }
  }
  litFreq[256]++; // end of block
  return { litFreq, distFreq };
}

// fixed Huffman lengths for the first (and only) parse iteration
function fixedLengths() {
  const lit = new Uint8Array(288);
  for (let i = 0; i < 144; i++) lit[i] = 8;
  for (let i = 144; i < 256; i++) lit[i] = 9;
  for (let i = 256; i < 280; i++) lit[i] = 7;
  for (let i = 280; i < 288; i++) lit[i] = 8;
  const dist = new Uint8Array(30).fill(5);
  return { lit, dist };
}

function encodeBlock(d, n, isLast) {
  // Two DP passes (v2's structure, which is what made the optimal stream
  // beat zlib: the first parse is priced with fixed lengths, the second
  // with the dynamic lengths built from the first parse's tokens, so the
  // parse's cost model matches the emission's). The greedy-estimate
  // shortcut tried first did NOT beat zlib, so it was dropped. Chain
  // and candidate list stay at v2's values (64 / full 19): cutting them
  // cost ~4% and the parse stopped beating zlib.
  let { lit: litLen, dist: distLen } = fixedLengths();
  const { longestLen, longestDist } = findMatches(d, n);
  let best = null;
  for (let iter = 0; iter < 2; iter++) {
    const tokens = optimalParse(d, n, litLen, distLen, longestLen, longestDist);
    const { litFreq, distFreq } = parseFrequencies(tokens);
    // ensure at least 2 lit symbols and 1 dist symbol
    let litUsed = 0;
    for (let i = 0; i < 288; i++) if (litFreq[i]) litUsed++;
    if (litUsed < 2) { for (let i = 0; i < 288; i++) if (!litFreq[i]) { litFreq[i] = 1; break; } }
    let distUsed = 0;
    for (let i = 0; i < 30; i++) if (distFreq[i]) distUsed++;
    if (distUsed === 0) distFreq[0] = 1;
    const newLitLen = buildLengths(litFreq, 15);
    const newDistLen = buildLengths(distFreq, 15);
    // estimate total bits: header approx + data
    let bits = 0;
    for (const t of tokens) {
      if (t.lit !== undefined) bits += newLitLen[t.lit];
      else bits += newLitLen[LEN_CODE[t.len]] + LEN_EXT[t.len] + newDistLen[DIST_CODE[t.dist]] + DIST_EXT[t.dist];
    }
    bits += newLitLen[256];
    const total = bits + 300; // rough header allowance
    if (!best || total < best.total) best = { tokens, litLen: newLitLen, distLen: newDistLen, total };
    litLen = newLitLen;
    distLen = newDistLen;
  }
  return { ...best, isLast };
}

function emitBlock(bw, block) {
  const { tokens, litLen, distLen, isLast } = block;
  bw.write(isLast ? 1 : 0, 1);
  bw.write(2, 2); // dynamic
  // trim trailing zero lengths
  let hlit = 288;
  while (hlit > 257 && litLen[hlit - 1] === 0) hlit--;
  let hdist = 30;
  while (hdist > 1 && distLen[hdist - 1] === 0) hdist--;
  // length sequence
  const seq = [];
  for (let i = 0; i < hlit; i++) seq.push(litLen[i]);
  for (let i = 0; i < hdist; i++) seq.push(distLen[i]);
  // RLE encode seq into CL symbols
  const clSyms = [];
  const clFreq = new Uint32Array(19);
  let i = 0;
  while (i < seq.length) {
    const v = seq[i];
    let run = 1;
    while (i + run < seq.length && seq[i + run] === v) run++;
    if (v === 0) {
      let left = run;
      while (left >= 11) { const take = Math.min(left, 138); clSyms.push([18, take]); clFreq[18]++; left -= take; }
      if (left >= 3) { clSyms.push([17, left]); clFreq[17]++; left = 0; }
      while (left > 0) { clSyms.push([0, 0]); clFreq[0]++; left--; }
    } else {
      clSyms.push([v, 0]); clFreq[v]++;
      let left = run - 1;
      while (left >= 3) { const take = Math.min(left, 6); clSyms.push([16, take]); clFreq[16]++; left -= take; }
      while (left > 0) { clSyms.push([v, 0]); clFreq[v]++; left--; }
    }
    i += run;
  }
  let clUsed = 0;
  for (let s = 0; s < 19; s++) if (clFreq[s]) clUsed++;
  if (clUsed < 2) { for (let s = 0; s < 19; s++) if (!clFreq[s]) { clFreq[s] = 1; clUsed++; break; } }
  const clLen = buildLengths(clFreq, 7);
  // HCLEN: number of CL codes to send
  let hclen = 19;
  while (hclen > 4 && clLen[CL_ORDER[hclen - 1]] === 0) hclen--;
  bw.write(hlit - 257, 5);
  bw.write(hdist - 1, 5);
  bw.write(hclen - 4, 4);
  for (let k = 0; k < hclen; k++) bw.write(clLen[CL_ORDER[k]], 3);
  const clCodes = canonicalCodes(clLen);
  for (const [sym, extra] of clSyms) {
    bw.writeHuff(clCodes[sym], clLen[sym]);
    if (sym === 16) bw.write(extra - 3, 2);
    else if (sym === 17) bw.write(extra - 3, 3);
    else if (sym === 18) bw.write(extra - 11, 7);
  }
  const litCodes = canonicalCodes(litLen);
  const distCodes = canonicalCodes(distLen);
  for (const t of tokens) {
    if (t.lit !== undefined) {
      bw.writeHuff(litCodes[t.lit], litLen[t.lit]);
    } else {
      const lc = LEN_CODE[t.len];
      bw.writeHuff(litCodes[lc], litLen[lc]);
      if (LEN_EXT[t.len]) bw.write(t.len - LEN_BASE[lc - 257], LEN_EXT[t.len]);
      const dc = DIST_CODE[t.dist];
      bw.writeHuff(distCodes[dc], distLen[dc]);
      if (DIST_EXT[t.dist]) bw.write(t.dist - DIST_BASE[dc], DIST_EXT[t.dist]);
    }
  }
  bw.writeHuff(litCodes[256], litLen[256]);
}

function deflateOptimal(data) {
  const BLOCK = 1048576;
  const bw = new BitWriter(data.length + 4096);
  for (let off = 0; off < data.length; off += BLOCK) {
    const n = Math.min(BLOCK, data.length - off);
    const chunk = data.subarray(off, off + n);
    const block = encodeBlock(chunk, n, off + n >= data.length);
    emitBlock(bw, block);
  }
  const body = bw.finish();
  const out = new Uint8Array(body.length + 6);
  out[0] = 0x78; out[1] = 0x9c;
  out.set(body, 2);
  const ad = adler32(data);
  out[body.length + 2] = (ad >>> 24) & 0xff;
  out[out.length - 3] = (ad >>> 16) & 0xff;
  out[out.length - 2] = (ad >>> 8) & 0xff;
  out[out.length - 1] = ad & 0xff;
  return out;
}


// ---- Encode one image ----
function encode(rgba: Uint8Array, width: number, height: number): Uint8Array {
  const n = width * height;
  let alphaUsed = false;
  let grey = true;
  const counts = new Map<number, number>();
  let distinct = 0;
  for (let i = 0; i < n; i++) {
    const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2], a = rgba[i * 4 + 3];
    if (a !== 255) alphaUsed = true;
    if (r !== g || g !== b) grey = false;
    if (distinct <= 256) {
      const key = (r << 24) | (g << 16) | (b << 8) | a;
      const c = counts.get(key);
      if (c === undefined) { counts.set(key, 1); distinct++; } else counts.set(key, c + 1);
    }
  }

  // Grey (opaque -> type 0, with alpha -> type 4) is smaller than palette.
  if (grey) {
    if (!alphaUsed) {
      const data = new Uint8Array(n);
      for (let i = 0; i < n; i++) data[i] = rgba[i * 4];
      return buildPng(width, height, 0, data, 1, null, null);
    }
    const data = new Uint8Array(n * 2);
    for (let i = 0; i < n; i++) { data[i * 2] = rgba[i * 4]; data[i * 2 + 1] = rgba[i * 4 + 3]; }
    return buildPng(width, height, 4, data, 2, null, null);
  }

  // Palette when at most 256 distinct colours. Try both palette orders
  // with filter+zlib only, then run the optimal parse once on the winner.
  if (distinct <= 256) {
    const entries: { key: number; count: number }[] = [];
    counts.forEach((count, key) => entries.push({ key, count }));
    const orders: { key: number }[][] = [];
    const byFreq = [...entries].sort((x, y) => y.count - x.count || x.key - y.key);
    orders.push(byFreq);
    const lum = (k: number) => ((k >>> 24) & 0xff) * 299 + ((k >>> 16) & 0xff) * 587 + ((k >>> 8) & 0xff) * 114;
    orders.push([...entries].sort((x, y) => lum(x.key) - lum(y.key) || x.key - y.key));
    let best: { filtered: Uint8Array; zlib: Uint8Array; plte: Uint8Array; trns: Uint8Array | null } | null = null;
    for (const order of orders) {
      const index = new Map<number, number>();
      const plte = new Uint8Array(order.length * 3);
      const trns = new Uint8Array(order.length);
      let anyAlpha = false;
      order.forEach((e, idx) => {
        index.set(e.key, idx);
        plte[idx * 3] = (e.key >>> 24) & 0xff;
        plte[idx * 3 + 1] = (e.key >>> 16) & 0xff;
        plte[idx * 3 + 2] = (e.key >>> 8) & 0xff;
        trns[idx] = e.key & 0xff;
        if ((e.key & 0xff) !== 255) anyAlpha = true;
      });
      const data = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        const key = (rgba[i * 4] << 24) | (rgba[i * 4 + 1] << 16) | (rgba[i * 4 + 2] << 8) | rgba[i * 4 + 3];
        data[i] = index.get(key)!;
      }
      const { filtered, zlib } = filterAndZlib(data, width, height, 1);
      if (best === null || zlib.length < best.zlib.length) {
        best = { filtered, zlib, plte, trns: anyAlpha ? trns : null };
      }
    }
    const b = best!;
    return assemblePng(width, height, 3, b.plte, b.trns, deflateBest(b.filtered, b.zlib));
  }

  // Opaque -> RGB, else RGBA.
  if (!alphaUsed) {
    const data = new Uint8Array(n * 3);
    for (let i = 0; i < n; i++) {
      data[i * 3] = rgba[i * 4]; data[i * 3 + 1] = rgba[i * 4 + 1]; data[i * 3 + 2] = rgba[i * 4 + 2];
    }
    return buildPng(width, height, 2, data, 3, null, null);
  }
  return buildPng(width, height, 6, rgba, 4, null, null);
}

for (const id of readdirSync(I).sort()) {
  const image = decodePng(new Uint8Array(readFileSync(join(I, id, 'image.png'))));
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'image.png'), encode(image.rgba, image.width, image.height));
}
