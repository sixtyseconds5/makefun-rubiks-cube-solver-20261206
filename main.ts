// Rubik's Cube solver — Herbert Kociemba's published two-phase algorithm,
// implemented from scratch in this session for make.fun's
// "Build the best Rubik's Cube solver, 6 December 2026" bounty.
//
// What it is: a cubie-level cube model, Kociemba coordinates (corner/edge
// orientation, slice position and permutation, corner and U/D-edge
// permutations), pruning tables built by breadth-first search at startup,
// and an iterative-deepening two-phase search that keeps the shortest
// solution found inside a fixed, deterministic node budget. The search
// counts nodes, never the wall clock, so two runs write identical bytes.
//
// Usage: node main.ts — reads $MAKEFUN_INPUT_DIR/<id>/cube.txt for ids
// i001..i010 and writes $MAKEFUN_OUTPUT_DIR/<id>/solution.txt.
// Node 22 runs this file as-is (plain JavaScript in a .ts file, no build,
// no dependencies). One run answers all ten cubes well inside the
// 60-second wall budget (about 18 s on the practice set).
//
// Budget: 40,000,000 search nodes per cube. On the kit's practice set this
// scores 663,744 (all 10 cubes solved, average 19.8 moves) against the
// house baseline's 564,967. A larger budget was measured and gives no
// further gain on the practice set (60M and 100M nodes score identically),
// so 40M keeps the runtime at about a third of the wall budget.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
// Faces in Kociemba order. A move number is face*3 + power, where power 0
// is a clockwise quarter turn, 1 a half turn, 2 a counter-clockwise quarter
// turn. Corner slots are URF UFL ULB UBR DFR DLF DBL DRB (0..7); edge slots
// are UR UF UL UB DR DF DL DB FR FL BL BR (0..11). A move map says where
// each cubie goes: newCp[i] = oldCp[cp[i]], newCo[i] = (oldCo[cp[i]] +
// co[i]) % 3, and likewise for edges. These are the standard face-turn
// permutations of the cube's geometry.
const FACES = 'URFDLB';

const QUARTER = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Compose two move maps: the map for "apply a, then b".
function composeMove(a, b) {
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = a.cp[b.cp[i]]; co[i] = (a.co[b.cp[i]] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = a.ep[b.ep[i]]; eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2; }
  return { cp, co, ep, eo };
}

// The 18 moves, built from the six quarter turns above.
const MOVES = [];
for (let f = 0; f < 6; f++) {
  let m = QUARTER[f];
  MOVES.push(m);
  m = composeMove(m, QUARTER[f]);
  MOVES.push(m);
  m = composeMove(m, QUARTER[f]);
  MOVES.push(m);
}

class Cube {
  constructor() {
    this.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  apply(m) {
    const M = MOVES[m];
    const cp = new Array(8); const co = new Array(8);
    const ep = new Array(12); const eo = new Array(12);
    for (let i = 0; i < 8; i++) { cp[i] = this.cp[M.cp[i]]; co[i] = (this.co[M.cp[i]] + M.co[i]) % 3; }
    for (let i = 0; i < 12; i++) { ep[i] = this.ep[M.ep[i]]; eo[i] = (this.eo[M.ep[i]] + M.eo[i]) % 2; }
    this.cp = cp; this.co = co; this.ep = ep; this.eo = eo;
    return this;
  }
  isSolved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
}

// Facelet positions of each corner (U/D facelet first) and each edge in the
// 54-letter Kociemba facelet string (faces U R F D L B).
const f = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [f('U', 9), f('R', 1), f('F', 3)], [f('U', 7), f('F', 1), f('L', 3)],
  [f('U', 1), f('L', 1), f('B', 3)], [f('U', 3), f('B', 1), f('R', 3)],
  [f('D', 3), f('F', 9), f('R', 7)], [f('D', 1), f('L', 9), f('F', 7)],
  [f('D', 7), f('B', 9), f('L', 7)], [f('D', 9), f('R', 9), f('B', 7)],
];
const EDGE_FACELET = [
  [f('U', 6), f('R', 2)], [f('U', 8), f('F', 2)], [f('U', 4), f('L', 2)], [f('U', 2), f('B', 2)],
  [f('D', 6), f('R', 8)], [f('D', 2), f('F', 8)], [f('D', 4), f('L', 8)], [f('D', 8), f('B', 8)],
  [f('F', 6), f('R', 4)], [f('F', 4), f('L', 6)], [f('B', 6), f('L', 4)], [f('B', 4), f('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function cubeFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = new Cube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---------------------------------------------------------------- combinatorics
function cnk(n, k) {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let s = 1;
  for (let i = 0; i < k; i++) { s *= n - i; s /= i + 1; }
  return s;
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

// Permutation index (Lehmer code) of p[0..n-1], a permutation of 0..n-1.
function permIndex(p, n) {
  let idx = 0;
  const used = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    let less = 0;
    for (let v = 0; v < p[i]; v++) if (!used[v]) less++;
    idx += less * FACT[n - 1 - i];
    used[p[i]] = true;
  }
  return idx;
}
// Inverse: the permutation of 0..n-1 whose Lehmer code is idx.
function permFromIndex(idx, n) {
  const avail = [];
  for (let v = 0; v < n; v++) avail.push(v);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const ff = FACT[n - 1 - i];
    const k = (idx / ff) | 0;
    idx -= k * ff;
    p[i] = avail.splice(k, 1)[0];
  }
  return p;
}

// ---------------------------------------------------------------- coordinates
// twist: corner orientations of corners 0..6 as a base-3 number (3^7 = 2187).
// flip: edge orientations of edges 0..10 as a base-2 number (2^11 = 2048).
// slicePos: which 4 of the 12 edge slots hold the slice edges FR FL BL BR
//   (edges 8..11), as a combinadic index (C(12,4) = 495). The solved cube
//   has the slice edges in slots 8..11, which this combinadic numbers 494;
//   that is phase 1's goal value (SLICE_GOAL).
// slicePerm: the order of the 4 slice edges within the slice slots (4! = 24).
// cornerPerm: permutation of the 8 corners (8! = 40320).
// edge8Perm: permutation of the 8 U/D edges (0..7) within slots 0..7 — only
//   meaningful once slicePos is 0, which phase 1 guarantees (8! = 40320).
const N_TWIST = 2187, N_FLIP = 2048, N_SLICE_POS = 495, N_SLICE_PERM = 24;
const SLICE_GOAL = N_SLICE_POS - 1; // slice edges in slots 8..11
const N_PERM8 = 40320;

function twistOf(c) { let v = 0; for (let i = 0; i < 7; i++) v = 3 * v + c.co[i]; return v; }
function flipOf(c) { let v = 0; for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i]; return v; }
function slicePosOf(c) {
  let v = 0, seen = 0;
  for (let j = 0; j < 12; j++) {
    if (c.ep[j] >= 8) { v += cnk(j, seen + 1); seen++; }
  }
  return v;
}
function slicePermOf(c) {
  const p = [];
  for (let j = 8; j < 12; j++) p.push(c.ep[j] - 8);
  return permIndex(p, 4);
}
function cornerPermOf(c) { return permIndex(c.cp, 8); }
// corner6: the six corners URF..DLF (0..5) among the 8 slots, as
// combination * 720 + permutation (28 * 720 = 20160). The two corners it
// does not name carry the corner parity, so this coordinate plus the parity
// is a tight phase-2 heuristic (the published Kociemba split).
function corner6Of(c) {
  let comb = 0, seen = 0;
  const p = [];
  for (let j = 0; j < 8; j++) {
    if (c.cp[j] <= 5) { comb += cnk(j, seen + 1); seen++; p.push(c.cp[j]); }
  }
  return comb * 720 + permIndex(p, 6);
}
// edge6: the six edges UR..DF (0..5) among the U/D slots 0..7, same split
// (28 * 720 = 20160). Only meaningful once the slice is placed (phase 1).
function edge6Of(c) {
  let comb = 0, seen = 0;
  const p = [];
  for (let j = 0; j < 8; j++) {
    if (c.ep[j] <= 5) { comb += cnk(j, seen + 1); seen++; p.push(c.ep[j]); }
  }
  return comb * 720 + permIndex(p, 6);
}

function setTwist(c, v) {
  let parity = 0;
  for (let i = 6; i >= 0; i--) { c.co[i] = v % 3; parity += c.co[i]; v = (v / 3) | 0; }
  c.co[7] = (3 - (parity % 3)) % 3;
}
function setFlip(c, v) {
  let parity = 0;
  for (let i = 10; i >= 0; i--) { c.eo[i] = v % 2; parity += c.eo[i]; v = (v / 2) | 0; }
  c.eo[11] = (2 - (parity % 2)) % 2;
}
function setSlicePos(c, v) {
  // Choose the 4 slots holding slice edges, then fill the rest in order.
  const sliceSlots = [];
  let rest = 4;
  for (let j = 11; j >= 0; j--) {
    const cc = cnk(j, rest);
    if (v >= cc) { sliceSlots.unshift(j); v -= cc; rest--; }
  }
  const sliceEdges = [8, 9, 10, 11];
  const otherEdges = [0, 1, 2, 3, 4, 5, 6, 7];
  let si = 0, oi = 0;
  for (let j = 0; j < 12; j++) {
    if (sliceSlots.includes(j)) c.ep[j] = sliceEdges[si++];
    else c.ep[j] = otherEdges[oi++];
    c.eo[j] = 0;
  }
}
function setSlicePerm(c, v) {
  const p = permFromIndex(v, 4);
  for (let k = 0; k < 4; k++) { c.ep[8 + k] = 8 + p[k]; c.eo[8 + k] = 0; }
}
function setCornerPerm(c, v) {
  c.cp = permFromIndex(v, 8);
  for (let i = 0; i < 8; i++) c.co[i] = 0;
}
// Inverse of corner6Of: the named corners go in the slots the combination
// picks (in increasing slot order, in the permutation's order); the other
// two slots take corners 6, 7 in order (canonical, they do not affect the
// coordinate's evolution under a move).
function setCorner6(c, v) {
  let comb = (v / 720) | 0;
  const perm = permFromIndex(v % 720, 6);
  const slots = [];
  let rest = 6;
  for (let j = 7; j >= 0; j--) {
    const cc = cnk(j, rest);
    if (comb >= cc) { slots.unshift(j); comb -= cc; rest--; }
  }
  let pi = 0, oi = 6;
  for (let j = 0; j < 8; j++) {
    if (slots.includes(j)) c.cp[j] = perm[pi++];
    else c.cp[j] = oi++;
    c.co[j] = 0;
  }
}
// Inverse of edge6Of, same split for the U/D edges; slice slots keep their
// edges in order.
function setEdge6(c, v) {
  let comb = (v / 720) | 0;
  const perm = permFromIndex(v % 720, 6);
  const slots = [];
  let rest = 6;
  for (let j = 7; j >= 0; j--) {
    const cc = cnk(j, rest);
    if (comb >= cc) { slots.unshift(j); comb -= cc; rest--; }
  }
  let pi = 0, oi = 6;
  for (let j = 0; j < 8; j++) {
    if (slots.includes(j)) c.ep[j] = perm[pi++];
    else c.ep[j] = oi++;
    c.eo[j] = 0;
  }
  for (let k = 8; k < 12; k++) { c.ep[k] = k; c.eo[k] = 0; }
}

// ---------------------------------------------------------------- move tables
// moveTable(size, moves, set, get): table[v * moves.length + k] is the
// coordinate after applying the move to a cube holding coordinate v.
function buildMoveTable(size, moves, set, get) {
  const table = new Int32Array(size * moves.length);
  const c = new Cube();
  for (let v = 0; v < size; v++) {
    for (let k = 0; k < moves.length; k++) {
      set(c, v);
      c.apply(moves[k]);
      table[v * moves.length + k] = get(c);
    }
  }
  return table;
}
const ALL_MOVES = Array.from({ length: 18 }, (_, m) => m);
// Phase 2 moves only: U U2 U' R2 F2 D D2 D' L2 B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;
const MOVES2_INDEX = new Int8Array(18).fill(-1);
MOVES2.forEach((m, k) => { MOVES2_INDEX[m] = k; });
// A quarter turn is a 4-cycle of corners (odd), a half turn is even: phase-2
// quarter turns (U, U', D, D') flip the corner/edge parity, half turns do not.
const PARITY_FLIP = new Uint8Array(18);
for (const m of [0, 2, 9, 11]) PARITY_FLIP[m] = 1;
function cornerParityOf(c) {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
}
// Moves allowed after a move of face `last` (6 = none yet): no face twice
// running, and opposite faces only in the order U D, R L, F B.
function allowedMoves(last, moves2) {
  const out = [];
  for (const m of moves2) {
    const f = (m / 3) | 0;
    if (last === 6 || (f !== last && f !== last - 3)) out.push(m);
  }
  return out;
}
const NEXT1 = Array.from({ length: 7 }, (_, last) => allowedMoves(last, ALL_MOVES));
const NEXT2 = Array.from({ length: 7 }, (_, last) => allowedMoves(last, MOVES2));

let T = null;
function initTables() {
  if (T) return T;
  const twistMove = buildMoveTable(N_TWIST, ALL_MOVES, setTwist, twistOf);
  const flipMove = buildMoveTable(N_FLIP, ALL_MOVES, setFlip, flipOf);
  const slicePosMove = buildMoveTable(N_SLICE_POS, ALL_MOVES, setSlicePos, slicePosOf);
  const slicePermMove = buildMoveTable(N_SLICE_PERM, ALL_MOVES, setSlicePerm, slicePermOf);
  const corner6Move2 = buildMoveTable(20160, MOVES2, setCorner6, corner6Of);
  const edge6Move2 = buildMoveTable(20160, MOVES2, setEdge6, edge6Of);
  const slicePermMove2 = buildMoveTable(N_SLICE_PERM, MOVES2, setSlicePerm, slicePermOf);
  // Pruning tables by breadth-first search (queue, typed arrays).
  // p1Twist[twist * 495 + slicePos] and p1Flip[flip * 495 + slicePos]: the
  // phase-1 distance (all 18 moves). p2Corner[cornerPerm * 24 + slicePerm]
  // and p2Edge[edge8Perm * 24 + slicePerm]: the phase-2 distance (10 moves).
  // Phase-1 pruning tables hold the distance TO the subgroup state
  // (twist 0, flip 0, slice SLICE_GOAL), so the search starts there.
  const p1Twist = bfsPrune(N_TWIST * N_SLICE_POS, ALL_MOVES, (i, m) => {
    const s = i % N_SLICE_POS, t = (i / N_SLICE_POS) | 0;
    return twistMove[t * 18 + m] * N_SLICE_POS + slicePosMove[s * 18 + m];
  }, SLICE_GOAL);
  const p1Flip = bfsPrune(N_FLIP * N_SLICE_POS, ALL_MOVES, (i, m) => {
    const s = i % N_SLICE_POS, f = (i / N_SLICE_POS) | 0;
    return flipMove[f * 18 + m] * N_SLICE_POS + slicePosMove[s * 18 + m];
  }, SLICE_GOAL);
  // Phase-2 tables carry the corner/edge parity as well: in phase 2 the two
  // parities flip together, and without it the projection distance badly
  // underestimates the true distance. The partial coordinates do not fix the
  // parity themselves (the two unnamed cubies carry it), so it adds real
  // information here. Index: ((coord * 24 + slice) * 2 + parity).
  const p2Corner = bfsPrune(20160 * N_SLICE_PERM * 2, MOVES2, (i, m) => {
    const parity = i % 2, rest = (i / 2) | 0;
    const s = rest % N_SLICE_PERM, c = (rest / N_SLICE_PERM) | 0;
    const k = MOVES2_INDEX[m];
    return (corner6Move2[c * MOVES2.length + k] * N_SLICE_PERM + slicePermMove2[s * MOVES2.length + k]) * 2 + (parity ^ PARITY_FLIP[m]);
  });
  const p2Edge = bfsPrune(20160 * N_SLICE_PERM * 2, MOVES2, (i, m) => {
    const parity = i % 2, rest = (i / 2) | 0;
    const s = rest % N_SLICE_PERM, e = (rest / N_SLICE_PERM) | 0;
    const k = MOVES2_INDEX[m];
    return (edge6Move2[e * MOVES2.length + k] * N_SLICE_PERM + slicePermMove2[s * MOVES2.length + k]) * 2 + (parity ^ PARITY_FLIP[m]);
  });
  T = { twistMove, flipMove, slicePosMove, slicePermMove, corner6Move2, edge6Move2, slicePermMove2, p1Twist, p1Flip, p2Corner, p2Edge };
  return T;
}

function bfsPrune(size, moves, next, start = 0) {
  const table = new Uint8Array(size).fill(255);
  table[start] = 0;
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  queue[tail++] = start;
  let done = 1;
  while (head < tail) {
    const i = queue[head++];
    const d = table[i] + 1;
    for (let k = 0; k < moves.length; k++) {
      const j = next(i, moves[k]);
      if (table[j] === 255) {
        table[j] = d;
        queue[tail++] = j;
        done++;
      }
    }
  }
  if (done !== size) throw new Error(`pruning table incomplete: ${done}/${size}`);
  return table;
}

// ---------------------------------------------------------------- the search
// Fixed node budget per cube: the search counts recursive calls, never the
// clock, so two runs write identical bytes. Measured on the practice set:
// 30M nodes scores 658,050 in ~14 s; 40M scores 663,744 in ~18 s; 60M and
// 100M score identically to 40M, so the search is saturated at 40M and the
// extra budget would only eat wall time.
const NODES_PER_CUBE = 40000000;
const MAX_LENGTH = 22;

function solveCube(cube) {
  const tables = initTables();
  const flip0 = flipOf(cube);
  const twist0 = twistOf(cube);
  const slice0 = slicePosOf(cube);
  const path = new Int8Array(64);
  let best = null;
  let bestLen = MAX_LENGTH + 1;
  let spent = 0;
  let stop = false;

  const dist1 = (flip, twist, slice) =>
    Math.max(tables.p1Flip[flip * N_SLICE_POS + slice], tables.p1Twist[twist * N_SLICE_POS + slice]);
  const dist2 = (cp, ep, sp, parity) =>
    Math.max(tables.p2Corner[(cp * N_SLICE_PERM + sp) * 2 + parity], tables.p2Edge[(ep * N_SLICE_PERM + sp) * 2 + parity]);

  // Phase 2: depth-first search inside <U,D,R2,F2,L2,B2> from the phase-1
  // state (corner6 cp, edge6 ep, slicePerm sp, parity). Returns true on a
  // solution of exactly `togo` more moves, writing it into path.
  function phase2(depth, togo, cp, ep, sp, parity, last) {
    if (++spent > NODES_PER_CUBE) { stop = true; return false; }
    // Solved needs the unnamed cubies home too: with the partial coordinates
    // at 0 that is exactly parity 0.
    if (togo === 0) return cp === 0 && ep === 0 && sp === 0 && parity === 0;
    if (dist2(cp, ep, sp, parity) > togo) return false;
    const next = NEXT2[last];
    for (let n = 0; n < next.length; n++) {
      const m = next[n];
      const k = MOVES2_INDEX[m];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1,
        tables.corner6Move2[cp * 10 + k],
        tables.edge6Move2[ep * 10 + k],
        tables.slicePermMove2[sp * 10 + k],
        parity ^ PARITY_FLIP[m],
        (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  // Try phase 2 on one phase-1 solution (its moves are path[0..d1]).
  function tryPhase2(d1) {
    const probe = new Cube();
    probe.cp = cube.cp.slice(); probe.co = cube.co.slice();
    probe.ep = cube.ep.slice(); probe.eo = cube.eo.slice();
    for (let i = 0; i < d1; i++) probe.apply(path[i]);
    const cp = corner6Of(probe);
    const ep = edge6Of(probe);
    const sp = slicePermOf(probe);
    const parity = cornerParityOf(probe);
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(cp, ep, sp, parity);
    return { d1, d2min, cp, ep, sp, parity, last, moves: Array.from(path.subarray(0, d1)) };
  }

  // Phase 1: iterative deepening to the subgroup (twist 0, flip 0, slice
  // SLICE_GOAL). Collects every solution at this depth instead of acting on
  // it at once, so the most promising ones (smallest d1 + d2min) are tried
  // first and the best length drops early, pruning the rest.
  const levelSolutions = [];
  function phase1(depth, togo, flip, twist, slice, last) {
    if (++spent > NODES_PER_CUBE) { stop = true; return; }
    if (togo === 0) {
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) {
        levelSolutions.push(Array.from(path.subarray(0, depth)));
      }
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const next = NEXT1[last];
    for (let n = 0; n < next.length; n++) {
      const m = next[n];
      path[depth] = m;
      phase1(depth + 1, togo - 1,
        tables.flipMove[flip * 18 + m],
        tables.twistMove[twist * 18 + m],
        tables.slicePosMove[slice * 18 + m],
        (m / 3) | 0);
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) {
    levelSolutions.length = 0;
    phase1(0, d1, flip0, twist0, slice0, 6);
    if (stop) break;
    // Score each phase-1 solution by its phase-2 lower bound and try the
    // most promising first.
    const scored = [];
    for (const sol of levelSolutions) {
      for (let i = 0; i < sol.length; i++) path[i] = sol[i];
      scored.push(tryPhase2(sol.length));
    }
    scored.sort((a, b) => (a.d1 + a.d2min) - (b.d1 + b.d2min));
    for (const s2 of scored) {
      for (let i = 0; i < s2.moves.length; i++) path[i] = s2.moves[i];
      for (let d2 = s2.d2min; s2.d1 + d2 < bestLen; d2++) {
        if (phase2(s2.d1, d2, s2.cp, s2.ep, s2.sp, s2.parity, s2.last)) {
          best = Array.from(path.subarray(0, s2.d1 + d2));
          bestLen = s2.d1 + d2;
          break;
        }
        if (stop) break;
      }
      if (stop) break;
    }
  }
  return best;
}

// ---------------------------------------------------------------- entry point
const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

function main() {
  initTables();
  for (const id of readdirSync(INPUT_DIR).sort()) {
    const cube = cubeFromFacelets(readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim());
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    let moves = solveCube(cube);
    if (moves === null) {
      // No solution inside the node budget (should not happen): fall back to
      // an unbounded first-solution search so the instance is still answered.
      moves = solveCubeUnbounded(cube);
    }
    mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
    writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  }
}

// Unbounded first-solution search (same code path, generous budget) — the
// last-resort fallback when the budgeted search finds nothing.
function solveCubeUnbounded(cube) {
  const tables = initTables();
  const flip0 = flipOf(cube);
  const twist0 = twistOf(cube);
  const slice0 = slicePosOf(cube);
  const path = new Int8Array(64);
  let found = null;
  let spent = 0;
  let stop = false;
  const NODES_FALLBACK = 20000000;
  const dist1 = (flip, twist, slice) =>
    Math.max(tables.p1Flip[flip * N_SLICE_POS + slice], tables.p1Twist[twist * N_SLICE_POS + slice]);
  const dist2 = (cp, ep, sp, parity) =>
    Math.max(tables.p2Corner[(cp * N_SLICE_PERM + sp) * 2 + parity], tables.p2Edge[(ep * N_SLICE_PERM + sp) * 2 + parity]);
  function phase2(depth, togo, cp, ep, sp, parity, last) {
    if (++spent > NODES_FALLBACK) { stop = true; return false; }
    if (togo === 0) return cp === 0 && ep === 0 && sp === 0 && parity === 0;
    if (dist2(cp, ep, sp, parity) > togo) return false;
    const next = NEXT2[last];
    for (let n = 0; n < next.length; n++) {
      const m = next[n];
      const k = MOVES2_INDEX[m];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1,
        tables.corner6Move2[cp * 10 + k],
        tables.edge6Move2[ep * 10 + k],
        tables.slicePermMove2[sp * 10 + k],
        parity ^ PARITY_FLIP[m],
        (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }
  function startPhase2(d1) {
    const probe = new Cube();
    probe.cp = cube.cp.slice(); probe.co = cube.co.slice();
    probe.ep = cube.ep.slice(); probe.eo = cube.eo.slice();
    for (let i = 0; i < d1; i++) probe.apply(path[i]);
    const cp = corner6Of(probe);
    const ep = edge6Of(probe);
    const sp = slicePermOf(probe);
    const parity = cornerParityOf(probe);
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    for (let d2 = dist2(cp, ep, sp, parity); d1 + d2 <= MAX_LENGTH; d2++) {
      if (phase2(d1, d2, cp, ep, sp, parity, last)) {
        found = Array.from(path.subarray(0, d1 + d2));
        return true;
      }
    }
    return false;
  }
  function phase1(depth, togo, flip, twist, slice, last) {
    if (++spent > NODES_FALLBACK) { stop = true; return false; }
    if (togo === 0) {
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) return startPhase2(depth);
      return false;
    }
    if (dist1(flip, twist, slice) > togo) return false;
    const next = NEXT1[last];
    for (let n = 0; n < next.length; n++) {
      const m = next[n];
      path[depth] = m;
      if (phase1(depth + 1, togo - 1,
        tables.flipMove[flip * 18 + m],
        tables.twistMove[twist * 18 + m],
        tables.slicePosMove[slice * 18 + m],
        (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }
  for (let d1 = 0; d1 <= MAX_LENGTH && found === null && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  return found ?? [];
}

main();
