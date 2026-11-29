// Room visibility for the Blender importer / Unity: which rooms can be seen from which.
// Worked out flat on a half-tile grid (one cell per tile quarter). Cells of a tile with an occluder that
// isn't a door block sight; doors count as open, windows and grilles don't block. Every tile of a room
// that doesn't block sight is sampled with an N×N grid of eye points, inset slightly from the tile edges.
// From each eye point, a permissive cast: a cell counts as seen if any ray from the point reaches any part
// of it. Rays that leave the grid see Outside (room id 0), as do seen cells with no room. Cells that block
// sight (walls) stop the rays; the wall cell that's hit is seen, nothing behind it.
// Seeing a cell with no map tile (or past the grid) also adds -2: space was seen.
// Runs in a worker (roomvis-worker.js) or directly.

// grid: { w, h, block: Uint8Array(w*h), owner: Int32Array(w*h) }  (cell = half a tile; owner 0 = outside)
// eyes: Float64Array of x, y pairs in cell units
// returns the set of room ids seen (0 = outside)
// stats (optional): { stamp: Int32Array(w*h), cur, all, room, max2 } counts the distinct cells seen (all and
// those in a room) and the longest sight line (squared, in cells) for one tile; set cur to a new number per tile
export function seenFrom(grid, eyes, seen = new Set(), onEye, cells, stats) {
  const { w, h, block, owner } = grid;
  let mark = null;
  if (cells || stats) mark = (c, ex, ey) => {
    if (cells) cells[c] = 1;
    if (stats) {
      const dx = (c % w) + 0.5 - ex, dy = Math.floor(c / w) + 0.5 - ey, d2 = dx * dx + dy * dy;
      if (d2 > stats.max2) stats.max2 = d2;
      if (stats.stamp[c] !== stats.cur) { stats.stamp[c] = stats.cur; stats.all++; if (owner[c] > 0) stats.room++; }
    }
  };
  for (let e = 0; e < eyes.length; e += 2) {
    const px = eyes[e], py = eyes[e + 1];
    const own = owner[Math.floor(py) * w + Math.floor(px)];
    if (own) seen.add(own);
    const own2 = grid.owner2 ? grid.owner2[Math.floor(py) * w + Math.floor(px)] : -1;
    if (own2 > 0) seen.add(own2);
    if (grid.space && grid.space[Math.floor(py) * w + Math.floor(px)]) seen.add(-2);
    if (mark) mark(Math.floor(py) * w + Math.floor(px), px, py);
    const local = onEye ? new Set() : seen;
    for (let q = 0; q < 4; q++) cone(grid, px, py, q, local, mark, stats);
    if (onEye) { for (const v of local) seen.add(v); onEye(e / 2, local); }
  }
  return seen;
}

// one 90° cone (q: 0 north, 1 east, 2 south, 3 west), rows outward from the eye
function cone(grid, px, py, q, seen, mark, stats) {
  const { w, h, block, owner } = grid;
  // turn the cone to "north": v outward from the eye, u across. North: x = u, y = v; east: x = v, y = u;
  // south: x = u, y = h - v; west: x = w - v, y = u (continuous; cells mirror accordingly)
  const ns = q === 0 || q === 2;
  const U = ns ? px : py;
  const V = q === 0 ? py : q === 1 ? px : q === 2 ? h - py : w - px;
  const vMax = ns ? h : w, uMax = ns ? w : h;
  const cell = (u, v) => {
    const x = q === 0 || q === 2 ? u : q === 1 ? v : w - 1 - v;
    const y = q === 1 || q === 3 ? u : q === 0 ? v : h - 1 - v;
    return y * w + x;
  };
  let open = [-1, 1];                         // open slope intervals [a0, b0, a1, b1, …]
  const v0 = Math.floor(V);
  for (let j = 1; open.length; j++) {
    const v = v0 + j;
    if (v >= vMax) {                          // still open past the grid: sight goes out into space
      seen.add(0); seen.add(-2);
      if (stats) { const d = v - V; if (d * d > stats.max2) stats.max2 = d * d; stats.escape = true; }
      return;
    }
    const near = v - V, far = near + 1;
    let blocks = null;
    // the cells under the open slopes in this row
    let n = 0, lastU = -Infinity;
    for (let i = 0; i < open.length; i += 2) {
      const sa = open[i], sb = open[i + 1];
      let uLo = Math.floor(U + Math.min(sa * near, sa * far)), uHi = Math.floor(U + Math.max(sb * near, sb * far));
      if (uLo <= lastU) uLo = lastU + 1;
      if (n + (uHi - uLo + 1) > BUF.us.length) grow(n + (uHi - uLo + 1));
      for (let u = uLo; u <= uHi; u++) BUF.us[n++] = u;
      if (uHi > lastU) lastU = uHi;
    }
    if (!n) break;
    const us = BUF.us, isB = BUF.isB, cidx = BUF.cidx, leftB = BUF.leftB, rightB = BUF.rightB;
    // inside one row a ray runs sideways too: going right (slope ≥ 0) it enters the row at U + s·near and
    // reaches a cell only if no wall lies between; going left likewise. So each cell gets the nearest wall
    // on each side within the row, and the slopes that would have to pass it are left out.
    for (let t = 0; t < n; t++) {
      const u = us[t];
      if (u < 0 || u >= uMax) { cidx[t] = -1; isB[t] = 0; continue; }
      cidx[t] = cell(u, v); isB[t] = block[cidx[t]];
    }
    let lb = -Infinity;
    for (let t = 0; t < n; t++) { if (t > 0 && us[t - 1] !== us[t] - 1) lb = -Infinity; leftB[t] = lb; if (isB[t]) lb = us[t]; }
    let rb = Infinity;
    for (let t = n - 1; t >= 0; t--) { if (t < n - 1 && us[t + 1] !== us[t] + 1) rb = Infinity; rightB[t] = rb; if (isB[t]) rb = us[t]; }
    for (let t = 0; t < n; t++) {
      const u = us[t], a = u - U, b = a + 1;
      let s0 = Math.min(a / near, a / far), s1 = Math.max(b / near, b / far);
      if (s1 <= -1 || s0 >= 1) continue;
      if (s0 < -1) s0 = -1;
      if (s1 > 1) s1 = 1;
      // slopes that reach this cell without crossing a wall in this row
      const limL = leftB[t] === -Infinity ? -Infinity : (leftB[t] + 1 - U) / near;   // going right: s ≥ limL
      const limR = rightB[t] === Infinity ? Infinity : (rightB[t] - U) / near;       // going left: s < limR
      const A0lo = -1, A0hi = Math.min(0, limR), A1lo = Math.max(0, limL), A1hi = 1;
      let vis = false;
      for (let k = 0; k < open.length && !vis; k += 2) {
        const lo = Math.max(open[k], s0), hi = Math.min(open[k + 1], s1);
        if (hi - lo <= 1e-9) continue;
        if (Math.min(hi, A0hi) - Math.max(lo, A0lo) > 1e-9 || Math.min(hi, A1hi) - Math.max(lo, A1lo) > 1e-9) vis = true;
      }
      if (!vis) continue;
      if (cidx[t] < 0) { seen.add(0); seen.add(-2); continue; }
      const c = cidx[t];
      // a wall stops the ray, but the part of it that's hit is seen (and so is the room it belongs to)
      seen.add(owner[c]); if (grid.owner2 && grid.owner2[c] >= 0) seen.add(grid.owner2[c]);
      if (grid.space && grid.space[c]) seen.add(-2);        // space seen (for "Space" in the lists)
      if (mark) mark(c, px, py);
      if (block[c]) (blocks || (blocks = [])).push(s0, s1);
    }
    if (blocks) open = subtract(open, blocks);
  }
}

// row buffers, reused (one set per worker / page)
const BUF = { us: new Int32Array(1024), isB: new Uint8Array(1024), cidx: new Int32Array(1024), leftB: new Float64Array(1024), rightB: new Float64Array(1024) };
function grow(n) {
  const m = Math.max(n, BUF.us.length * 2);
  const old = BUF.us; BUF.us = new Int32Array(m); BUF.us.set(old); BUF.isB = new Uint8Array(m); BUF.cidx = new Int32Array(m); BUF.leftB = new Float64Array(m); BUF.rightB = new Float64Array(m);
}

function subtract(open, blocks) {
  let cur = open;
  for (let i = 0; i < blocks.length; i += 2) {
    const a = blocks[i], b = blocks[i + 1], next = [];
    for (let k = 0; k < cur.length; k += 2) {
      const x = cur[k], y = cur[k + 1];
      if (b <= x || a >= y) { next.push(x, y); continue; }
      if (a > x + 1e-12) next.push(x, a);
      if (b < y - 1e-12) next.push(b, y);
    }
    cur = next;
    if (!cur.length) break;
  }
  return cur;
}

// eye points of one tile, in cell units: n×n, from inset to 1 − inset across the tile
export function tileEyes(x, y, n, inset, out) {
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const fx = inset + (1 - 2 * inset) * (n === 1 ? 0.5 : i / (n - 1));
    const fy = inset + (1 - 2 * inset) * (n === 1 ? 0.5 : j / (n - 1));
    out.push((x + fx) * 2, (y + fy) * 2);
  }
  return out;
}
