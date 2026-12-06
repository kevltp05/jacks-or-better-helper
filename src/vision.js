// Card reading for the camera app. Pure functions over an image
// { data: Uint8ClampedArray (RGBA), width, height } - no DOM, no camera.
//
// Pipeline per frame:
//   1. detect   - find five white card-shaped blobs in a row (or one long white
//                 strip of five touching cards) and get each card's four corners.
//   2. flatten  - map the card's top-left corner region to a fixed-size patch,
//                 undoing the camera angle, and express it as "ink" relative to
//                 that card's own paper colour.
//   3. segment  - find the ink shapes in that patch: the rank on top, the small
//                 suit mark under it. Their position and size do not matter.
//   4. match    - stretch each shape to a standard size and compare it with a
//                 bank of ranks drawn in many typefaces and suits in several
//                 styles, using normalised correlation.
//
// Nothing here depends on one particular card design.

export const TEMPLATE_VERSION = 2;
export const RANK_W = 24; // standard size a rank shape is stretched to
export const RANK_H = 32;
export const SUIT_W = 24;
export const SUIT_H = 24;

// The corner region that holds the index, as fractions of the card. It starts
// slightly outside the card and reaches past the small suit mark, because some
// card designs put that mark low and close to the edge.
const REGION = { u0: -0.02, v0: -0.02, u1: 0.42, v1: 0.62 };
const PATCH_W = 80;
const PATCH_H = 163;
const PATCH = PATCH_W * PATCH_H;

const MIN_SCORE = 0.6; // below this a match is rejected rather than guessed
const MIN_LEAD = 0.05; // a rank must beat the best different rank by this much
// For suits the lead is judged as a share of the most it could be for that pair
// of shapes: a club and a spade are so alike that even a perfect club only
// leads a spade by a little. 1 = exactly the winner, 0 = a coin flip.
const MIN_SUIT_LEAD = 0.3;
// The darkest part of a rank or suit mark must be at least this much darker than
// the paper (0..255). A corner washed out by a reflection fails this.
const MIN_INK = 90;
// Real red marks measure roughly 140 to 230 and black ones about -10 to 20, so
// the gap between these two limits is where the reader refuses to decide.
const RED_SURE = 70; // redness above this: certainly hearts/diamonds
const BLACK_SURE = 30; // redness below this: certainly clubs/spades

// ---------- detection ----------

function otsuThreshold(histogram, total) {
  let sumAll = 0;
  for (let i = 0; i < 256; i++) sumAll += i * histogram[i];
  let sumBelow = 0;
  let countBelow = 0;
  let best = 0;
  let threshold = 127;
  for (let i = 0; i < 256; i++) {
    countBelow += histogram[i];
    if (countBelow === 0) continue;
    const countAbove = total - countBelow;
    if (countAbove === 0) break;
    sumBelow += i * histogram[i];
    const meanBelow = sumBelow / countBelow;
    const meanAbove = (sumAll - sumBelow) / countAbove;
    const between = countBelow * countAbove * (meanBelow - meanAbove) * (meanBelow - meanAbove);
    if (between > best) {
      best = between;
      threshold = i;
    }
  }
  return threshold;
}

// Pick five blobs that look like a row of same-sized cards. Returns them left
// to right, or null.
function pickRow(blobs) {
  blobs.sort((p, q) => p.cx - q.cx);
  let bestRow = null;
  let bestArea = 0;
  for (let start = 0; start + 5 <= blobs.length; start++) {
    const row = [blobs[start]];
    for (let j = start + 1; j < blobs.length && row.length < 5; j++) {
      const last = row[row.length - 1];
      const next = blobs[j];
      const heightRatio = next.h / last.h;
      const gap = (next.cx - last.cx) / ((next.w + last.w) / 2);
      if (
        heightRatio > 0.75 && heightRatio < 1.33 &&
        Math.abs(next.cy - last.cy) < 0.35 * last.h &&
        gap > 0.8 && gap < 2.2
      ) {
        row.push(next);
      }
    }
    if (row.length < 5) continue;
    // Spacing must be even: a stray blob in the middle would break it.
    const gaps = [];
    for (let i = 1; i < 5; i++) gaps.push(row[i].cx - row[i - 1].cx);
    const meanGap = (gaps[0] + gaps[1] + gaps[2] + gaps[3]) / 4;
    if (gaps.some((value) => Math.abs(value - meanGap) > 0.3 * meanGap)) continue;
    const area = row.reduce((sum, blob) => sum + blob.area, 0);
    if (area > bestArea) {
      bestArea = area;
      bestRow = row;
    }
  }
  return bestRow;
}

export function createDetector() {
  let capacity = 0;
  let gray;
  let seen;
  let stack;
  const histogram = new Uint32Array(256);

  // Returns { quads, threshold, layout, debug } or null. quads = five cards left
  // to right, each [topLeft, topRight, bottomRight, bottomLeft] as {x, y} pixels.
  return function detect(image, wantDebug = false) {
    const { data, width, height } = image;
    const step = Math.max(1, Math.floor(Math.max(width, height) / 420));
    const w = Math.floor(width / step);
    const h = Math.floor(height / step);
    if (w * h > capacity) {
      capacity = w * h;
      gray = new Uint8Array(capacity);
      seen = new Uint8Array(capacity);
      stack = new Int32Array(capacity);
    }

    // "Whiteness" = the smallest colour channel. White is high; coloured text
    // (yellow pay table, red card backs) and dark background are low.
    histogram.fill(0);
    let n = 0;
    for (let y = 0; y < h; y++) {
      let p = y * step * width * 4;
      for (let x = 0; x < w; x++, p += step * 4) {
        const r = data[p];
        const g = data[p + 1];
        const b = data[p + 2];
        const m = r < g ? (r < b ? r : b) : g < b ? g : b;
        gray[n++] = m;
        histogram[m]++;
      }
    }
    const threshold = otsuThreshold(histogram, n);

    // Connected white regions, keeping those shaped like one card, or like a
    // strip of five cards side by side.
    seen.fill(0, 0, n);
    const blobs = [];
    const wide = []; // white regions too wide for one card: maybe several touching
    const debug = wantDebug ? { step, threshold, regions: [] } : null;
    for (let i = 0; i < n; i++) {
      if (seen[i] || gray[i] <= threshold) continue;
      let top = 0;
      stack[top++] = i;
      seen[i] = 1;
      let area = 0;
      let minX = w;
      let maxX = 0;
      let minY = h;
      let maxY = 0;
      // Furthest pixels along each diagonal: rough corners, in small-image units.
      let tl = Infinity, tlK = 0, br = -Infinity, brK = 0;
      let tr = -Infinity, trK = 0, bl = Infinity, blK = 0;
      while (top > 0) {
        const k = stack[--top];
        const x = k % w;
        const y = (k - x) / w;
        area++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (x + y < tl) { tl = x + y; tlK = k; }
        if (x + y > br) { br = x + y; brK = k; }
        if (x - y > tr) { tr = x - y; trK = k; }
        if (x - y < bl) { bl = x - y; blK = k; }
        if (x > 0 && !seen[k - 1] && gray[k - 1] > threshold) { seen[k - 1] = 1; stack[top++] = k - 1; }
        if (x < w - 1 && !seen[k + 1] && gray[k + 1] > threshold) { seen[k + 1] = 1; stack[top++] = k + 1; }
        if (y > 0 && !seen[k - w] && gray[k - w] > threshold) { seen[k - w] = 1; stack[top++] = k - w; }
        if (y < h - 1 && !seen[k + w] && gray[k + w] > threshold) { seen[k + w] = 1; stack[top++] = k + w; }
      }
      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      if (bw < 14 || bh < 20) continue;
      const aspect = bw / bh;
      const fill = area / (bw * bh);
      const blob = {
        minX, maxX, minY, maxY, w: bw, h: bh, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2,
        area, corners: [tlK, trK, brK, blK],
      };
      let kind = "ignored";
      if (fill >= 0.55 && aspect >= 0.45 && aspect <= 1.0) {
        blobs.push(blob);
        kind = "card";
      } else if (fill >= 0.55 && aspect > 1.0 && aspect <= 4.9) {
        wide.push(blob);
        kind = "wide";
      }
      if (debug && area > 150) {
        debug.regions.push({ kind, x: minX * step, y: minY * step, w: bw * step, h: bh * step, aspect: +aspect.toFixed(2), fill: +fill.toFixed(2) });
      }
    }

    // Sharpen each rough corner at full resolution, looking only in a small
    // window around it so a neighbouring card can never be picked up.
    const reach = step + 2;
    const signX = [1, -1, -1, 1]; // which way "outward" is for tl, tr, br, bl
    const signY = [1, 1, -1, -1];
    const cornersOf = (blob) =>
      blob.corners.map((k, corner) => {
        const cx = (k % w) * step;
        const cy = ((k - (k % w)) / w) * step;
        const x0 = Math.max(0, cx - reach);
        const x1 = Math.min(width - 1, cx + reach + step - 1);
        const y0 = Math.max(0, cy - reach);
        const y1 = Math.min(height - 1, cy + reach + step - 1);
        let best = Infinity;
        let bestX = cx;
        let bestY = cy;
        for (let y = y0; y <= y1; y++) {
          let p = (y * width + x0) * 4;
          for (let x = x0; x <= x1; x++, p += 4) {
            const r = data[p];
            const g = data[p + 1];
            const b = data[p + 2];
            const m = r < g ? (r < b ? r : b) : g < b ? g : b;
            if (m <= threshold) continue;
            const outward = signX[corner] * x + signY[corner] * y; // smaller = further out
            if (outward < best) { best = outward; bestX = x; bestY = y; }
          }
        }
        return { x: bestX, y: bestY };
      });

    // Cards that touch read as one wide white region. Work out how many cards
    // it holds (from the width of the separate cards beside it, or five if the
    // whole row is one strip) and cut it into that many equal cards.
    let touching = false;
    for (const blob of wide) {
      const widths = blobs
        .filter((card) => !card.quad && card.h > 0.8 * blob.h && card.h < 1.25 * blob.h)
        .map((card) => card.w)
        .sort((p, q) => p - q);
      const aspect = blob.w / blob.h;
      let count = 0;
      if (widths.length > 0) count = Math.round(blob.w / widths[widths.length >> 1]);
      else if (aspect >= 3.0) count = 5;
      if (count < 2 || count > 5) continue;
      const map = squareToQuad(cornersOf(blob));
      const point = (u, v) => {
        const den = map[6] * u + map[7] * v + 1;
        return { x: (map[0] * u + map[1] * v + map[2]) / den, y: (map[3] * u + map[4] * v + map[5]) / den };
      };
      for (let i = 0; i < count; i++) {
        blobs.push({
          w: blob.w / count, h: blob.h, cx: blob.minX + ((i + 0.5) * blob.w) / count, cy: blob.cy,
          area: blob.area / count,
          quad: [point(i / count, 0), point((i + 1) / count, 0), point((i + 1) / count, 1), point(i / count, 1)],
        });
      }
      touching = true;
    }

    const row = pickRow(blobs);
    if (row) {
      return {
        quads: row.map((blob) => blob.quad || cornersOf(blob)),
        threshold, debug,
        layout: touching && row.some((blob) => blob.quad) ? "touching" : "separate",
      };
    }
    return debug ? { quads: null, threshold, debug } : null;
  };
}

// ---------- flattening ----------

// Projective map from the unit square to a quad [tl, tr, br, bl].
// Returns [a, b, c, d, e, f, g, h]: x = (a u + b v + c) / (g u + h v + 1), etc.
export function squareToQuad(quad) {
  const [p0, p1, p2, p3] = quad;
  const dx1 = p1.x - p2.x;
  const dx2 = p3.x - p2.x;
  const sx = p0.x - p1.x + p2.x - p3.x;
  const dy1 = p1.y - p2.y;
  const dy2 = p3.y - p2.y;
  const sy = p0.y - p1.y + p2.y - p3.y;
  const den = dx1 * dy2 - dy1 * dx2;
  const g = den === 0 ? 0 : (sx * dy2 - dx2 * sy) / den;
  const h = den === 0 ? 0 : (dx1 * sy - sx * dy1) / den;
  return [
    p1.x - p0.x + g * p1.x, p3.x - p0.x + h * p3.x, p0.x,
    p1.y - p0.y + g * p1.y, p3.y - p0.y + h * p3.y, p0.y,
    g, h,
  ];
}

// ---------- shape helpers (also used by the template maker) ----------

// Average the rectangle x0..x1, y0..y1 (inclusive, in pixels) of `src` into
// `out` (outW x outH), stretching it to fill. Each output pixel is the mean of
// a 3x3 grid of bilinear samples.
export function resampleBox(src, srcW, x0, y0, x1, y1, out, outW, outH) {
  const spanX = x1 - x0 + 1;
  const spanY = y1 - y0 + 1;
  for (let j = 0; j < outH; j++) {
    for (let i = 0; i < outW; i++) {
      let sum = 0;
      for (let b = 0; b < 3; b++) {
        let fy = y0 + ((j + (b + 0.5) / 3) / outH) * spanY - 0.5;
        if (fy < y0) fy = y0; else if (fy > y1) fy = y1;
        const yy = y1 > y0 ? Math.min(y1 - 1, fy | 0) : y0;
        const ty = y1 > y0 ? fy - yy : 0;
        const rowA = yy * srcW;
        const rowB = (y1 > y0 ? yy + 1 : yy) * srcW;
        for (let a = 0; a < 3; a++) {
          let fx = x0 + ((i + (a + 0.5) / 3) / outW) * spanX - 0.5;
          if (fx < x0) fx = x0; else if (fx > x1) fx = x1;
          const xx = x1 > x0 ? Math.min(x1 - 1, fx | 0) : x0;
          const tx = x1 > x0 ? fx - xx : 0;
          const xb = x1 > x0 ? xx + 1 : xx;
          sum +=
            (src[rowA + xx] * (1 - tx) + src[rowA + xb] * tx) * (1 - ty) +
            (src[rowB + xx] * (1 - tx) + src[rowB + xb] * tx) * ty;
        }
      }
      out[j * outW + i] = sum / 9;
    }
  }
}

// Make a shape comparable: subtract its mean and scale to unit length.
// Returns false when the shape is blank.
export function normaliseShape(values) {
  let mean = 0;
  for (let i = 0; i < values.length; i++) mean += values[i];
  mean /= values.length;
  let norm = 0;
  for (let i = 0; i < values.length; i++) {
    values[i] -= mean;
    norm += values[i] * values[i];
  }
  if (norm < values.length) return false;
  norm = Math.sqrt(norm);
  for (let i = 0; i < values.length; i++) values[i] /= norm;
  return true;
}

// ---------- reading one card ----------

const RED_SUITS = [false, true, true, false]; // clubs, diamonds, hearts, spades
const BLACK_SUITS = [true, false, false, true];

export function createReader(bank) {
  if (
    !bank || bank.version !== TEMPLATE_VERSION ||
    bank.rankW !== RANK_W || bank.rankH !== RANK_H || bank.suitW !== SUIT_W || bank.suitH !== SUIT_H ||
    !Array.isArray(bank.ranks) || !Array.isArray(bank.suits)
  ) {
    throw new Error("Card templates are missing or out of date. Re-run the template maker.");
  }
  const prepare = (entries, key) =>
    entries
      .map((entry) => {
        const data = Float32Array.from(entry.data);
        return normaliseShape(data) ? { value: entry[key], data } : null;
      })
      .filter(Boolean);
  const rankBank = prepare(bank.ranks, "rank");
  const suitBank = prepare(bank.suits, "suit");

  // Scratch space, reused for every card.
  const bufR = new Float32Array(PATCH);
  const bufG = new Float32Array(PATCH);
  const bufB = new Float32Array(PATCH);
  const ink = new Float32Array(PATCH);
  const red = new Float32Array(PATCH);
  const mark = new Int16Array(PATCH); // 0 = not ink, -1 = ink not yet labelled, >0 = shape number
  const stack = new Int32Array(PATCH);
  const levels = new Uint16Array(256);
  const rankShape = new Float32Array(RANK_W * RANK_H);
  const suitShape = new Float32Array(SUIT_W * SUIT_H);
  const perValue = new Float32Array(13);

  // Fill bufR/G/B with the corner region of the card, flattened.
  function sample(image, map) {
    const { data, width, height } = image;
    const [a, b, c, d, e, f, g, h] = map;
    let n = 0;
    for (let j = 0; j < PATCH_H; j++) {
      const v = REGION.v0 + ((j + 0.5) / PATCH_H) * (REGION.v1 - REGION.v0);
      for (let i = 0; i < PATCH_W; i++) {
        const u = REGION.u0 + ((i + 0.5) / PATCH_W) * (REGION.u1 - REGION.u0);
        const den = g * u + h * v + 1;
        let px = (a * u + b * v + c) / den;
        let py = (d * u + e * v + f) / den;
        if (!(px > 0)) px = 0; else if (px > width - 1.001) px = width - 1.001;
        if (!(py > 0)) py = 0; else if (py > height - 1.001) py = height - 1.001;
        const x0 = px | 0;
        const y0 = py | 0;
        const fx = px - x0;
        const fy = py - y0;
        const q = (y0 * width + x0) * 4;
        const q2 = q + width * 4;
        const w00 = (1 - fx) * (1 - fy);
        const w10 = fx * (1 - fy);
        const w01 = (1 - fx) * fy;
        const w11 = fx * fy;
        bufR[n] = data[q] * w00 + data[q + 4] * w10 + data[q2] * w01 + data[q2 + 4] * w11;
        bufG[n] = data[q + 1] * w00 + data[q + 5] * w10 + data[q2 + 1] * w01 + data[q2 + 5] * w11;
        bufB[n] = data[q + 2] * w00 + data[q + 6] * w10 + data[q2 + 2] * w01 + data[q2 + 6] * w11;
        n++;
      }
    }
  }

  // Turn the sampled colours into ink (0 = bare paper, 255 = solid ink) and
  // redness, both measured against this card's own paper colour so that a dim
  // picture or a colour cast from the room lighting cancels out.
  function toInk() {
    levels.fill(0);
    for (let i = 0; i < PATCH; i++) {
      const r = bufR[i], g = bufG[i], b = bufB[i];
      levels[(r < g ? (r < b ? r : b) : g < b ? g : b) | 0]++;
    }
    // Paper colour = average of the brightest fifth of the region.
    let level = 255;
    for (let count = 0; level > 0; level--) {
      count += levels[level];
      if (count >= PATCH * 0.2) break;
    }
    let paperR = 0, paperG = 0, paperB = 0, paperCount = 0;
    for (let i = 0; i < PATCH; i++) {
      const r = bufR[i], g = bufG[i], b = bufB[i];
      if ((r < g ? (r < b ? r : b) : g < b ? g : b) >= level) {
        paperR += r; paperG += g; paperB += b; paperCount++;
      }
    }
    paperR = Math.max(1, paperR / paperCount);
    paperG = Math.max(1, paperG / paperCount);
    paperB = Math.max(1, paperB / paperCount);
    for (let i = 0; i < PATCH; i++) {
      const r = bufR[i] / paperR;
      const g = bufG[i] / paperG;
      const b = bufB[i] / paperB;
      const lightest = r < g ? (r < b ? r : b) : g < b ? g : b;
      ink[i] = lightest >= 1 ? 0 : 255 * (1 - lightest);
      red[i] = 255 * (r - (g + b) / 2);
    }
  }

  // Connected ink shapes in the patch (touching diagonally counts).
  function findShapes(threshold) {
    for (let i = 0; i < PATCH; i++) mark[i] = ink[i] > threshold ? -1 : 0;
    const shapes = [];
    for (let i = 0; i < PATCH; i++) {
      if (mark[i] !== -1) continue;
      const id = shapes.length + 1;
      let top = 0;
      stack[top++] = i;
      mark[i] = id;
      let area = 0, minX = PATCH_W, maxX = 0, minY = PATCH_H, maxY = 0, peak = 0;
      while (top > 0) {
        const k = stack[--top];
        const x = k % PATCH_W;
        const y = (k - x) / PATCH_W;
        area++;
        if (ink[k] > peak) peak = ink[k];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= PATCH_H) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= PATCH_W) continue;
            const m = yy * PATCH_W + xx;
            if (mark[m] === -1) { mark[m] = id; stack[top++] = m; }
          }
        }
      }
      shapes.push({ id, area, minX, maxX, minY, maxY, w: maxX - minX + 1, h: maxY - minY + 1, peak });
    }
    return shapes;
  }

  // Best-matching value in a bank, its lead over the best different value, and
  // that lead as a share of the largest lead those two shapes allow.
  const bestEntry = new Array(13).fill(null);
  function match(shape, entries, allowed) {
    perValue.fill(-1);
    bestEntry.fill(null);
    for (const entry of entries) {
      if (allowed && !allowed[entry.value]) continue;
      const template = entry.data;
      let dot = 0;
      for (let i = 0; i < template.length; i++) dot += shape[i] * template[i];
      if (dot > perValue[entry.value]) {
        perValue[entry.value] = dot;
        bestEntry[entry.value] = entry;
      }
    }
    let best = -1, bestScore = -1, runner = -1, runnerUp = -1;
    for (let value = 0; value < 13; value++) {
      if (perValue[value] > bestScore) {
        runner = best;
        runnerUp = bestScore;
        bestScore = perValue[value];
        best = value;
      } else if (perValue[value] > runnerUp) {
        runner = value;
        runnerUp = perValue[value];
      }
    }
    const lead = bestScore - Math.max(0, runnerUp);
    let share = 1;
    if (best >= 0 && runner >= 0 && bestEntry[runner]) {
      const p = bestEntry[best].data;
      const q = bestEntry[runner].data;
      let alike = 0;
      for (let i = 0; i < p.length; i++) alike += p[i] * q[i];
      share = lead / Math.max(0.02, 1 - alike);
    }
    return { value: best, score: bestScore, lead, share };
  }

  const refuse = (reason, extra = {}) => ({
    card: -1, ok: false, reason, rankScore: 0, rankLead: 0, suitScore: 0, suitLead: 0, redness: 0, ...extra,
  });

  // Find the rank and the small suit mark among the ink shapes at one ink
  // threshold. Returns their boxes, or { reason } when it cannot.
  function locate(threshold) {
    const shapes = findShapes(threshold).filter(
      (shape) =>
        shape.area >= 12 &&
        shape.minX > 0 && shape.minY > 0 && // touching the left/top edge: card border or background
        shape.maxX < PATCH_W - 1 // touching the right edge: a portrait or other artwork
    );

    // The rank: the highest tall-enough shape that starts in the left part.
    let seed = null;
    for (const shape of shapes) {
      if (shape.h < PATCH_H * 0.14 || shape.h > PATCH_H * 0.85 || shape.minX > PATCH_W * 0.55) continue;
      if (!seed || shape.minY < seed.minY) seed = shape;
    }
    if (!seed) return { reason: "no rank found" };

    if (seed.h <= PATCH_H * 0.5) {
      const rank = { x0: seed.minX, x1: seed.maxX, y0: seed.minY, y1: seed.maxY, peak: seed.peak };
      const used = new Set([seed.id]);
      // A two-character rank ("10"): join a neighbour of the same height beside it.
      for (const shape of shapes) {
        if (used.has(shape.id)) continue;
        const sameBand = shape.minY >= seed.minY - 0.2 * seed.h && shape.maxY <= seed.maxY + 0.2 * seed.h;
        const gap = Math.max(shape.minX - rank.x1, rank.x0 - shape.maxX);
        if (sameBand && shape.h >= 0.6 * seed.h && gap < 0.45 * seed.h) {
          rank.x0 = Math.min(rank.x0, shape.minX);
          rank.x1 = Math.max(rank.x1, shape.maxX);
          rank.y0 = Math.min(rank.y0, shape.minY);
          rank.y1 = Math.max(rank.y1, shape.maxY);
          rank.peak = Math.max(rank.peak, shape.peak);
          used.add(shape.id);
        }
      }
      const rankH = rank.y1 - rank.y0 + 1;
      // The small suit mark: the biggest shape just under the rank.
      let found = null;
      for (const shape of shapes) {
        if (used.has(shape.id)) continue;
        if (shape.minY < rank.y1 - 0.1 * rankH || shape.minY - rank.y1 > 0.9 * rankH) continue;
        if (shape.minX > rank.x1 || shape.h < 0.35 * rankH || shape.h > 1.6 * rankH) continue;
        if (shape.maxY >= PATCH_H - 1) continue; // cut off by the bottom of the region
        if (!found || shape.area > found.area) found = shape;
      }
      if (found) {
        return {
          rank,
          suit: { x0: found.minX, x1: found.maxX, y0: found.minY, y1: found.maxY, peak: found.peak, id: found.id },
        };
      }
      if (used.size > 1 || seed.h < PATCH_H * 0.28) return { reason: "no suit mark found" };
    }

    // The rank and the suit mark touch and came out as one tall shape: cut it
    // at its narrowest row (its "waist").
    let waist = -1;
    let narrowest = Infinity;
    let total = 0;
    const from = Math.round(seed.minY + 0.35 * seed.h);
    const to = Math.round(seed.minY + 0.75 * seed.h);
    for (let y = seed.minY; y <= seed.maxY; y++) {
      let count = 0;
      for (let x = seed.minX; x <= seed.maxX; x++) if (mark[y * PATCH_W + x] === seed.id) count++;
      total += count;
      if (y >= from && y <= to && count < narrowest) { narrowest = count; waist = y; }
    }
    if (waist < 0 || narrowest > 0.6 * (total / seed.h)) return { reason: "no suit mark found" };
    const boxOf = (yFrom, yTo) => {
      const box = { x0: PATCH_W, x1: -1, y0: PATCH_H, y1: -1, peak: 0, id: seed.id };
      for (let y = yFrom; y <= yTo; y++) {
        for (let x = seed.minX; x <= seed.maxX; x++) {
          const k = y * PATCH_W + x;
          if (mark[k] !== seed.id) continue;
          if (x < box.x0) box.x0 = x;
          if (x > box.x1) box.x1 = x;
          if (y < box.y0) box.y0 = y;
          if (y > box.y1) box.y1 = y;
          if (ink[k] > box.peak) box.peak = ink[k];
        }
      }
      return box;
    };
    const rank = boxOf(seed.minY, waist - 1);
    const suit = boxOf(waist + 1, seed.maxY);
    if (rank.x1 < 0 || suit.x1 < 0 || rank.y1 - rank.y0 < 6 || suit.y1 - suit.y0 < 6) return { reason: "no suit mark found" };
    return { rank, suit };
  }

  let lastLocated = null;
  function read(image, quad) {
    lastLocated = null;
    sample(image, squareToQuad(quad));
    toInk();

    // Ink threshold: about half of the darkest ink present, within sensible
    // limits. If that leaves the rank and suit stuck together, try harder ones.
    levels.fill(0);
    for (let i = 0; i < PATCH; i++) levels[ink[i] | 0]++;
    let darkest = 255;
    for (let count = 0; darkest > 0; darkest--) {
      count += levels[darkest];
      if (count >= PATCH * 0.02) break;
    }
    const base = Math.min(110, Math.max(60, darkest * 0.45));
    let located = null;
    for (const threshold of [base, Math.max(base + 30, 140), 185]) {
      located = locate(threshold);
      if (!located.reason) break;
    }
    lastLocated = located;
    if (located.reason) return refuse(located.reason);
    const { rank: rankBox, suit: suitBox } = located;
    if (rankBox.peak < MIN_INK) return refuse("rank washed out");
    if (suitBox.peak < MIN_INK) return refuse("suit mark washed out");

    // How red is the suit mark's ink?
    let inkSum = 0, redSum = 0;
    for (let y = suitBox.y0; y <= suitBox.y1; y++) {
      for (let x = suitBox.x0; x <= suitBox.x1; x++) {
        const k = y * PATCH_W + x;
        if (mark[k] !== suitBox.id) continue;
        inkSum += ink[k];
        redSum += ink[k] * red[k];
      }
    }
    const redness = inkSum > 0 ? redSum / inkSum : 0;

    resampleBox(ink, PATCH_W, rankBox.x0, rankBox.y0, rankBox.x1, rankBox.y1, rankShape, RANK_W, RANK_H);
    resampleBox(ink, PATCH_W, suitBox.x0, suitBox.y0, suitBox.x1, suitBox.y1, suitShape, SUIT_W, SUIT_H);
    if (!normaliseShape(rankShape) || !normaliseShape(suitShape)) return refuse("blank shape", { redness });

    const rank = match(rankShape, rankBank, null);
    const allowed = redness > RED_SURE ? RED_SUITS : redness < BLACK_SURE ? BLACK_SUITS : null;
    const suitMatch = match(suitShape, suitBank, allowed);
    const result = {
      card: rank.value >= 0 && suitMatch.value >= 0 ? rank.value * 4 + suitMatch.value : -1,
      ok: false,
      reason: "",
      rankScore: rank.score,
      rankLead: rank.lead,
      suitScore: suitMatch.score,
      suitLead: suitMatch.share,
      redness,
    };
    if (result.card < 0) result.reason = "no match";
    else if (rank.score < MIN_SCORE) result.reason = "rank unclear";
    else if (rank.lead < MIN_LEAD) result.reason = "rank too close to another";
    else if (suitMatch.score < MIN_SCORE) result.reason = "suit unclear";
    else if (suitMatch.share < MIN_SUIT_LEAD) result.reason = "suit too close to another";
    else if (!allowed) result.reason = "cannot tell red from black";
    else result.ok = true;
    return result;
  }

  // For test pages: a copy of the flattened corner of the card just read, and
  // where the rank and suit were found in it.
  read.snapshot = () => ({
    width: PATCH_W, height: PATCH_H, ink: Float32Array.from(ink),
    rank: lastLocated && lastLocated.rank, suit: lastLocated && lastLocated.suit,
  });
  return read;
}

// Detector + reader together. process(image) returns
//   { quads, readings, hand, layout, detectMs, readMs, debug }
// quads is null when no row of five cards was found; hand is the five card
// integers left to right, or null when any card could not be read confidently.
export function createVision(bank, { debug = false } = {}) {
  const detect = createDetector();
  const read = createReader(bank);
  return function process(image) {
    const start = performance.now();
    const found = detect(image, debug);
    const detectMs = performance.now() - start;
    if (!found || !found.quads) {
      return { quads: null, readings: null, hand: null, detectMs, readMs: 0, debug: found ? found.debug : null };
    }
    const readings = found.quads.map((quad) => {
      const reading = read(image, quad);
      if (debug) reading.patch = read.snapshot();
      return reading;
    });
    let hand = readings.map((reading) => reading.card);
    if (!readings.every((reading) => reading.ok) || new Set(hand).size !== 5) hand = null;
    return {
      quads: found.quads, readings, hand, layout: found.layout,
      detectMs, readMs: performance.now() - start - detectMs, debug: found.debug,
    };
  };
}
