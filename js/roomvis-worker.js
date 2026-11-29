// Worker for room visibility: { grid, tiles: [[room, x, y, eyes(Float64Array)]…] }
// posts { type: 'tiles', items: [[room, x, y, [ids seen], cells seen, room cells seen, longest sight (cells)]…] }
// in batches, then { type: 'done' }
import { seenFrom } from './roomvis.js?v=8';

self.onmessage = (ev) => {
  const { grid, tiles } = ev.data;
  const stats = { stamp: new Int32Array(grid.w * grid.h), cur: 0, all: 0, room: 0, max2: 0 };
  let batch = [], t = performance.now();
  for (const [room, x, y, eyes] of tiles) {
    stats.cur++; stats.all = 0; stats.room = 0; stats.max2 = 0; stats.escape = false;
    const seen = seenFrom(grid, eyes, new Set(), null, null, stats);
    batch.push([room, x, y, [...seen], stats.all, stats.room, Math.sqrt(stats.max2)]);
    if (performance.now() - t > 250) { self.postMessage({ type: 'tiles', items: batch }); batch = []; t = performance.now(); }
  }
  self.postMessage({ type: 'tiles', items: batch });
  self.postMessage({ type: 'done' });
};
