// Rubik's Cube solver for make.fun's "Build the best Rubik's Cube solver" bounty.
//
// Kociemba's two-phase algorithm, written from scratch for this entry:
//   phase 1  IDA* over the group to <U,D,R2,F2,L2,B2>, with two pruning tables
//            (twist x slice, flip x slice) sharing one slice coordinate;
//   phase 2  from every phase-1 endpoint it reaches, IDA* inside the subgroup
//            with its own two pruning tables (corner perm x slice perm,
//            U/D-edge perm x slice perm).
//
// Rather than stopping at the first phase-1 endpoint (which is what a textbook
// two-phase does, and what the house baseline's first view is), the search
// enumerates *all* endpoints up to a depth it can afford, records the phase-2
// lower bound of each, and then completes them best-first: endpoints are ordered
// by phase-1 length + phase-2 lower bound, and each one's phase-2 completion is
// solved optimally, so the best split among them wins. It also solves the
// inverse cube (the same cube read backwards) and keeps the shorter of the two
// answers, which is free in the half-turn metric and finds shorter splits on
// some cubes.
//
// Everything is deterministic: the search counts nodes against a fixed budget,
// never the wall clock, and uses no randomness. Node 22's native TypeScript
// stripping runs this file as it is (it is plain JavaScript).

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- the cube
// Cubie model: corner permutation + orientation (8), edge permutation +
// orientation (12). The 18 face turns are U, U2, U', R, ... B' in that order.
// The facelet layout and the six turn tables follow the public cubie notation
// of Kociemba's cube (and of cubejs 1.3.2, MIT; see NOTICE): faces U, R, F, D,
// L, B, nine facelets each, read row by row from outside the cube.

const FACES = 'URFDLB';
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495, N_CP = 40320, N_EP = 40320, N_SP = 24;
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN2 = new Uint8Array(18);
for (const m of MOVES2) IN2[m] = 1;
const NEXT1 = Array.from({ length: 7 }, (_, last) => {
  const out = [];
  for (let f = 0; f < 6; f++) if (last === 6 || (f !== last && f !== last - 3)) for (let p = 0; p < 3; p++) out.push(f * 3 + p);
  return Int8Array.from(out);
});
const NEXT2A = Array.from({ length: 7 }, (_, last) =>
  Int8Array.from(MOVES2.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3))));

function mkCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function mulCorner(c, m) {
  const cp = new Array(8), co = new Array(8);
  for (let t = 0; t < 8; t++) { const f = m.cp[t]; cp[t] = c.cp[f]; co[t] = (c.co[f] + m.co[t]) % 3; }
  c.cp = cp; c.co = co;
}
function mulEdge(c, m) {
  const ep = new Array(12), eo = new Array(12);
  for (let t = 0; t < 12; t++) { const f = m.ep[t]; ep[t] = c.ep[f]; eo[t] = (c.eo[f] + m.eo[t]) % 2; }
  c.ep = ep; c.eo = eo;
}
function turn(c, m) {
  const f = BASIC[(m / 3) | 0], p = m % 3;
  for (let k = 0; k <= p; k++) { mulCorner(c, f); mulEdge(c, f); }
}

/** The cube a facelet string names, or null when it names none. */
function fromFacelets(s) {
  if (typeof s === 'string') s = s.trim();
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = mkCube(), seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]], col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); c.cp[i] = j; c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b), o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); c.ep[i] = j; c.eo[i] = o;
  }
  return c;
}

// ---------------------------------------------------------------- coordinates

function getTwist(c) { let v = 0; for (let i = 0; i < 7; i++) v = 3 * v + c.co[i]; return v; }
function setTwist(c, v) {
  let p = 0;
  for (let i = 6; i >= 0; i--) { const o = v % 3; v = (v / 3) | 0; c.co[i] = o; p += o; }
  c.co[7] = (3 - (p % 3)) % 3;
}
function getFlip(c) { let v = 0; for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i]; return v; }
function setFlip(c, v) {
  let p = 0;
  for (let i = 10; i >= 0; i--) { const o = v % 2; v = (v / 2) | 0; c.eo[i] = o; p += o; }
  c.eo[11] = (2 - (p % 2)) % 2;
}
// The four middle-layer edges, as a 12-bit mask of the places that hold one.
const MASK_IDX = new Int16Array(4096).fill(-1);
{
  let k = 0;
  for (let m = 0; m < 4096; m++) {
    let x = m, n = 0;
    while (x) { n += x & 1; x >>= 1; }
    if (n === 4) MASK_IDX[m] = k++;
  }
}
function getSliceMask(c) { let m = 0; for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) m |= 1 << i; return m; }
function getSlice(c) { return MASK_IDX[getSliceMask(c)]; }

const FAC = [1, 1, 2, 6, 24, 120, 720, 5040];
function permRank(p, n) {
  let idx = 0;
  for (let i = 0; i < n; i++) { let c = 0; for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++; idx += c * FAC[n - 1 - i]; }
  return idx;
}
function permUnrank(idx, n, out) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) { const f = FAC[n - 1 - i]; const k = (idx / f) | 0; idx -= k * f; out[i] = avail.splice(k, 1)[0]; }
  return out;
}
function getCP(c) { return permRank(c.cp, 8); }
function getSP(c) { const p = [c.ep[8] - 8, c.ep[9] - 8, c.ep[10] - 8, c.ep[11] - 8]; return permRank(p, 4); }
function getEP8(c) { return permRank(c.ep.slice(0, 8), 8); }

// ---------------------------------------------------------------- tables

const T = {};

function bfs(size, start, kind) {
  const tab = new Uint8Array(size).fill(255), q = new Int32Array(size);
  let head = 0, tail = 0;
  tab[start] = 0; q[tail++] = start;
  if (kind === 0) {
    while (head < tail) {
      const s = q[head++], d = tab[s] + 1, twb = ((s / N_SLICE) | 0) * 18, slb = (s % N_SLICE) * 18;
      for (let m = 0; m < 18; m++) { const j = T.twist[twb + m] * N_SLICE + T.slice[slb + m]; if (tab[j] === 255) { tab[j] = d; q[tail++] = j; } }
    }
  } else if (kind === 1) {
    while (head < tail) {
      const s = q[head++], d = tab[s] + 1, flb = ((s / N_SLICE) | 0) * 18, slb = (s % N_SLICE) * 18;
      for (let m = 0; m < 18; m++) { const j = T.flip[flb + m] * N_SLICE + T.slice[slb + m]; if (tab[j] === 255) { tab[j] = d; q[tail++] = j; } }
    }
  } else if (kind === 2) {
    while (head < tail) {
      const s = q[head++], d = tab[s] + 1, cpb = ((s / N_SP) | 0) * 10, spb = (s % N_SP) * 10;
      for (let j = 0; j < 10; j++) { const k = T.cp[cpb + j] * N_SP + T.sp[spb + j]; if (tab[k] === 255) { tab[k] = d; q[tail++] = k; } }
    }
  } else {
    while (head < tail) {
      const s = q[head++], d = tab[s] + 1, epb = ((s / N_SP) | 0) * 10, spb = (s % N_SP) * 10;
      for (let j = 0; j < 10; j++) { const k = T.ep[epb + j] * N_SP + T.sp[spb + j]; if (tab[k] === 255) { tab[k] = d; q[tail++] = k; } }
    }
  }
  if (tail !== size) throw new Error('BFS covered ' + tail + ' of ' + size + ' states');
  return tab;
}

/** Builds every table once: move tables, then the four pruning tables. */
function initTables() {
  const c = mkCube();
  T.twist = new Int16Array(N_TWIST * 18);
  T.flip = new Int16Array(N_FLIP * 18);
  T.slice = new Int16Array(N_SLICE * 18);
  for (let i = 0; i < N_TWIST; i++) {
    setTwist(c, i);
    const co = c.co.slice();
    for (let m = 0; m < 18; m++) {
      for (let t = 0; t < 8; t++) c.co[t] = co[t];
      const f = BASIC[(m / 3) | 0];
      for (let k = 0; k <= m % 3; k++) mulCorner(c, f);
      T.twist[i * 18 + m] = getTwist(c);
    }
  }
  for (let i = 0; i < N_FLIP; i++) {
    setFlip(c, i);
    const eo = c.eo.slice();
    for (let m = 0; m < 18; m++) {
      for (let t = 0; t < 12; t++) c.eo[t] = eo[t];
      const f = BASIC[(m / 3) | 0];
      for (let k = 0; k <= m % 3; k++) mulEdge(c, f);
      T.flip[i * 18 + m] = getFlip(c);
    }
  }
  const masks = [];
  for (let m = 0; m < 4096; m++) if (MASK_IDX[m] >= 0) masks[MASK_IDX[m]] = m;
  const epm = BASIC.map((b) => b.ep);
  for (let i = 0; i < N_SLICE; i++) {
    const mk = masks[i];
    for (let m = 0; m < 18; m++) {
      const ep = epm[(m / 3) | 0];
      let cur = mk;
      for (let k = 0; k <= m % 3; k++) {
        let nm = 0;
        for (let t = 0; t < 12; t++) if (cur & (1 << ep[t])) nm |= 1 << t;
        cur = nm;
      }
      T.slice[i * 18 + m] = MASK_IDX[cur];
    }
  }
  // Corner permutation, the 10 phase-2 moves only.
  T.cp = new Uint16Array(N_CP * 10);
  const per = new Array(8), tmp = new Array(8), p = new Array(8);
  for (let i = 0; i < N_CP; i++) {
    permUnrank(i, 8, per);
    for (let j = 0; j < 10; j++) {
      const m = MOVES2[j], mp = BASIC[(m / 3) | 0].cp;
      for (let t = 0; t < 8; t++) p[t] = per[t];
      for (let k = 0; k <= m % 3; k++) { for (let t = 0; t < 8; t++) tmp[t] = p[mp[t]]; for (let t = 0; t < 8; t++) p[t] = tmp[t]; }
      T.cp[i * 10 + j] = permRank(p, 8);
    }
  }
  // U/D edges (8 permutation) and the middle-layer permutation (24).
  T.ep = new Uint16Array(N_EP * 10);
  T.sp = new Uint8Array(N_SP * 10);
  const full = new Array(12), base = new Array(12);
  for (let i = 0; i < N_EP; i++) {
    permUnrank(i, 8, per);
    for (let t = 0; t < 8; t++) base[t] = per[t];
    for (let t = 8; t < 12; t++) base[t] = t;
    for (let j = 0; j < 10; j++) {
      const m = MOVES2[j], mp = BASIC[(m / 3) | 0].ep;
      for (let t = 0; t < 12; t++) full[t] = base[t];
      for (let k = 0; k <= m % 3; k++) { for (let t = 0; t < 12; t++) tmp[t] = full[mp[t]]; for (let t = 0; t < 12; t++) full[t] = tmp[t]; }
      T.ep[i * 10 + j] = permRank(full.slice(0, 8), 8);
    }
  }
  for (let i = 0; i < N_SP; i++) {
    permUnrank(i, 4, per);
    for (let j = 0; j < 10; j++) {
      const m = MOVES2[j], mp = BASIC[(m / 3) | 0].ep;
      for (let t = 0; t < 8; t++) full[t] = t;
      for (let t = 0; t < 4; t++) full[t + 8] = per[t] + 8;
      for (let k = 0; k <= m % 3; k++) { for (let t = 0; t < 12; t++) tmp[t] = full[mp[t]]; for (let t = 0; t < 12; t++) full[t] = tmp[t]; }
      const q = [full[8] - 8, full[9] - 8, full[10] - 8, full[11] - 8];
      T.sp[i * 10 + j] = permRank(q, 4);
    }
  }
  T.SLICE_G1 = MASK_IDX[0xF00];
  T.tws = bfs(N_TWIST * N_SLICE, T.SLICE_G1, 0);
  T.fls = bfs(N_FLIP * N_SLICE, T.SLICE_G1, 1);
  T.csp = bfs(N_CP * N_SP, 0, 2);
  T.esp = bfs(N_EP * N_SP, 0, 3);
}

// ---------------------------------------------------------------- the search

const M2J = new Int8Array(18);
MOVES2.forEach((m, j) => { M2J[m] = j; });
const NODES = { n: 0, limit: 0 };

function moveName(m) { return FACES[(m / 3) | 0] + (m % 3 === 1 ? '2' : m % 3 === 2 ? "'" : ''); }
function invertMove(m) { return m % 3 === 0 ? m + 2 : m % 3 === 2 ? m - 2 : m; }

/** The inverse cube state (the same cube, read backwards). */
function inverseCube(c) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[c.cp[i]] = i; co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[c.ep[i]] = i; eo[c.ep[i]] = c.eo[i]; }
  return { cp, co, ep, eo };
}

/**
 * One two-phase search of `cube`, limited to `budget` nodes. Returns a move
 * list or null. Deterministic: only the node count matters.
 */
function solveOne(cube, budget, d1max) {
  NODES.n = 0;
  NODES.limit = budget;
  const flip0 = getFlip(cube), twist0 = getTwist(cube), slice0 = getSlice(cube);
  const dist1 = (flip, twist, slice) => Math.max(T.fls[flip * N_SLICE + slice], T.tws[twist * N_SLICE + slice]);
  const dist2 = (cp, ep, sp) => Math.max(T.csp[cp * N_SP + sp], T.esp[ep * N_SP + sp]);
  const path = new Int8Array(64);
  const cands = [];
  let stop = false;

  // Every endpoint of the phase-1 search: its depth, its phase-2 lower bound,
  // the subgroup state, and the phase-1 moves.
  function collect(depth) {
    const c = { cp: cube.cp.slice(), co: cube.co.slice(), ep: cube.ep.slice(), eo: cube.eo.slice() };
    for (let i = 0; i < depth; i++) turn(c, path[i]);
    const cp = getCP(c), ep = getEP8(c), sp = getSP(c);
    cands.push([depth, dist2(cp, ep, sp), cp, ep, sp, Array.from(path.subarray(0, depth))]);
  }
  function phase1(depth, togo, flip, twist, slice, last) {
    NODES.n++;
    if (NODES.n > NODES.limit) { stop = true; return; }
    if (togo === 0) {
      if (twist === 0 && flip === 0 && slice === T.SLICE_G1 && (depth === 0 || !IN2[path[depth - 1]])) collect(depth);
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const nx = NEXT1[last];
    for (let k = 0; k < nx.length; k++) {
      const m = nx[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1, T.flip[flip * 18 + m], T.twist[twist * 18 + m], T.slice[slice * 18 + m], (m / 3) | 0);
      if (stop) return;
    }
  }

  const lo = Math.max(1, dist1(flip0, twist0, slice0));
  const enumCap = Math.max(200000, Math.floor(budget * 0.7));
  NODES.limit = enumCap;
  for (let dd = lo; dd <= d1max && !stop; dd++) phase1(0, dd, flip0, twist0, slice0, 6);

  // Best-first completion: order the endpoints by depth + lower bound and let
  // each one's optimal phase-2 answer tighten the best total.
  cands.sort((a, b) => (a[0] + a[1]) - (b[0] + b[1]) || a[0] - b[0]);
  NODES.limit = budget;
  stop = false;
  let best = null, bestLen = 99;
  const p2 = new Int8Array(64);
  function phase2(depth, togo, cp, ep, sp, last) {
    NODES.n++;
    if (NODES.n > NODES.limit) { stop = true; return false; }
    if (togo === 0) return cp === 0 && ep === 0 && sp === 0;
    if (dist2(cp, ep, sp) > togo) return false;
    const nx = NEXT2A[last];
    for (let k = 0; k < nx.length; k++) {
      const m = nx[k];
      p2[depth] = m;
      if (phase2(depth + 1, togo - 1, T.cp[cp * 10 + M2J[m]], T.ep[ep * 10 + M2J[m]], T.sp[sp * 10 + M2J[m]], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }
  for (let i = 0; i < cands.length; i++) {
    const d = cands[i][0], h = cands[i][1];
    if (d + h >= bestLen) break;
    if (stop) break;
    const limit = bestLen - 1 - d;
    if (h > limit) continue;
    const cp = cands[i][2], ep = cands[i][3], sp = cands[i][4], pre = cands[i][5];
    let got = -1;
    for (let dd = h; dd <= limit; dd++) {
      if (phase2(0, dd, cp, ep, sp, 6)) { got = dd; break; }
      if (stop) break;
    }
    if (got >= 0) {
      best = pre.concat(Array.from(p2.subarray(0, got)));
      bestLen = best.length;
      if (bestLen <= 2) break;
    }
  }
  return best;
}

/** The shorter of the cube's own answer and the inverse cube's answer. */
function solveCube(cube, quota) {
  const a = solveOne(cube, Math.floor(quota * 0.55), 11);
  const inv = inverseCube(cube);
  const b = solveOne(inv, Math.floor(quota * 0.45), 11);
  let best = a;
  if (b !== null) {
    const back = new Array(b.length);
    for (let i = 0; i < b.length; i++) back[i] = invertMove(b[b.length - 1 - i]);
    if (best === null || back.length < best.length) best = back;
  }
  if (best === null) {
    // A last wide pass, so an instance is never left unanswered.
    best = solveOne(cube, 12000000, 12);
  }
  return best;
}

// ---------------------------------------------------------------- the run

const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

initTables();
const ids = readdirSync(INPUT).sort();
for (const id of ids) {
  // only the set's instance directories, never a stray file in the mount
  if (!/^i\d{3}$/.test(id)) continue;
  const text = readFileSync(join(INPUT, id, 'cube.txt'), 'utf8');
  const cube = fromFacelets(text);
  if (cube === null) throw new Error(id + '/cube.txt names no cube');
  const moves = solveCube(cube, 3000000);
  mkdirSync(join(OUTPUT, id), { recursive: true });
  writeFileSync(join(OUTPUT, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
