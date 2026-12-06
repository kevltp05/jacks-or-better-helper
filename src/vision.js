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

export const TEMPLATE_VERSION = 3;
// Rank number 13 in the bank is not a rank: it is the decoy class, shapes that
// a damaged rank can turn into (a lone 1 or 0 from a "10", a 9 without its
// tail). A card whose rank matches a decoy best, or barely beats one, is refused.
const DECOY = 13;
const RANK_VALUES = 14;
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
// The lower part of the card, where the designs print one large suit mark. It
// gives a second, independent reading of the suit.
const LOWER_REGION = { u0: 0.03, v0: 0.42, u1: 0.97, v1: 0.99 };
const LOWER_W = 72;
const LOWER_H = 61;

// Match quality below this is rejected rather than guessed. Ranks on the real
// test pictures never scored under 0.74; a blurred, dark, far-away 8 once
// scored 0.64 as a 4, which is why the floor sits between the two.
const MIN_SCORE = 0.68;
const MIN_LEAD = 0.08; // a rank must beat the best different rank by this much (real cards: 0.12 or more)
// For suits the lead is judged as a share of the most it could be for that pair
// of shapes: a club and a spade are so alike that even a perfect club only
// leads a spade by a little. 1 = exactly the winner, 0 = a coin flip.
const MIN_SUIT_LEAD = 0.3;
// ...and it must also lead by this much outright, because that share is
// unreliable when the two reference shapes being compared are nearly identical.
const MIN_SUIT_MARGIN = 0.03;
// A card narrower than this many camera pixels is too small to read safely:
// its rank is only about ten pixels tall and breaks into fragments.
const MIN_CARD_WIDTH = 52;
// Every card is read a second time with the ink threshold lowered to this
// fraction. If the answer changes, the reading was balanced on a knife edge
// (a stem that just separated, a stroke that just broke) and is refused.
const SECOND_LOOK = 0.85;
// Two normalised shapes that correlate at least this well are the same shape.
const SAME_SHAPE = 0.95;
// When the rank and suit mark touched and had to be cut apart, part of the
// rank may have been cut off (a 9 without its tail reads as a Q), so the match
// must be this strong before it is believed.
const MIN_SCORE_AFTER_CUT = 0.85;
// Rank search shortlist: this many best quick matches overall, plus this many
// for each rank, go on to the full comparison.
const OVERALL_KEPT = 48;
const PER_RANK_KEPT = 3;
// The darkest part of a rank or suit mark must be at least this much darker than
// the paper (0..255). A corner washed out by a reflection fails this.
const MIN_INK = 90;
// ...and at least this many pixels of the flattened mark must be that dark.
const MIN_STRONG_PIXELS = 10;
// The large suit mark counts as a confident reading at this score and lead.
const BIG_SUIT_SCORE = 0.8;
const BIG_SUIT_MARGIN = 0.04;
// Club or spade, from the "rise" of the LARGE suit mark (see riseOf). Measured
// on real pictures, on an outside reviewer's synthetic machines and on the
// practice cards under blur: clubs came out at 0.13 or less (95% at 0.09 or
// less), spades at 0.12 or more (95% at 0.16 or more). Between the two limits
// the mark casts no vote. The small mark is too noisy to vote at all.
const CLUB_RISE = 0.07; // this or less: a club
const SPADE_RISE = 0.15; // this or more: a spade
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

    // Cards that touch read as one wide white region. Take everything on the
    // same line as the biggest such region, and find how many cards each piece
    // must hold (five in all) so that every card comes out about the same width.
    let touching = false;
    wide.sort((p, q) => q.area - p.area);
    for (const anchor of wide.slice(0, 3)) {
      const line = [...blobs.filter((blob) => !blob.quad), ...wide]
        .filter((blob) => blob.h > 0.8 * anchor.h && blob.h < 1.25 * anchor.h && Math.abs(blob.cy - anchor.cy) < 0.35 * anchor.h)
        .sort((p, q) => p.cx - q.cx);
      if (line.length > 5) continue;
      let best = null;
      const counts = new Array(line.length).fill(1);
      const consider = (index, left) => {
        if (index === line.length - 1) {
          counts[index] = left;
          const units = line.map((blob, i) => blob.w / counts[i]);
          const widest = Math.max(...units);
          const narrowest = Math.min(...units);
          const shape = units.reduce((sum, value) => sum + value, 0) / units.length / anchor.h;
          const spread = widest / narrowest;
          if (shape >= 0.5 && shape <= 1.0 && spread <= 1.3 && (!best || spread < best.spread)) best = { spread, counts: counts.slice() };
          return;
        }
        for (let k = 1; k <= left - (line.length - 1 - index); k++) {
          counts[index] = k;
          consider(index + 1, left - k);
        }
      };
      if (line.length >= 1) consider(0, 5);
      if (!best) continue;
      line.forEach((blob, n) => {
        const count = best.counts[n];
        if (count < 2) return;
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
      });
      touching = true;
      break;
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

// Half-resolution copy of a rank shape (24x32 -> 12x16), normalised. Used for
// a quick first pass over the bank.
const COARSE_W = RANK_W / 2;
const COARSE_H = RANK_H / 2;
function coarsen(shape, out) {
  for (let j = 0; j < COARSE_H; j++) {
    for (let i = 0; i < COARSE_W; i++) {
      const p = j * 2 * RANK_W + i * 2;
      out[j * COARSE_W + i] = shape[p] + shape[p + 1] + shape[p + RANK_W] + shape[p + RANK_W + 1];
    }
  }
  // (normaliseShape is not used here: its "is this blank?" test assumes ink on
  // a 0..255 scale, and this input is already normalised to tiny values.)
  let mean = 0;
  for (let i = 0; i < out.length; i++) mean += out[i];
  mean /= out.length;
  let norm = 0;
  for (let i = 0; i < out.length; i++) {
    out[i] -= mean;
    norm += out[i] * out[i];
  }
  if (!(norm > 0)) return false;
  norm = Math.sqrt(norm);
  for (let i = 0; i < out.length; i++) out[i] /= norm;
  return true;
}

// With capture on, every reading also carries the raw shapes it was made from
// (reading.shapes), for building training data. Off in the app.
export function createReader(bank, { exactSearch = false, capture = false } = {}) {
  if (
    !bank || bank.version !== TEMPLATE_VERSION ||
    bank.rankW !== RANK_W || bank.rankH !== RANK_H || bank.suitW !== SUIT_W || bank.suitH !== SUIT_H ||
    !Array.isArray(bank.ranks) || !Array.isArray(bank.suits)
  ) {
    throw new Error("Card templates are missing or out of date. Re-run the template maker.");
  }
  // Every entry must be the right size and finite, and every rank and suit
  // must be present: a missing competitor would make a lead look stronger.
  const prepare = (entries, key, size, count, what) => {
    const seen = new Set();
    const prepared = [];
    for (const entry of entries) {
      const value = entry[key];
      if (!Number.isInteger(value) || value < 0 || value >= count || !Array.isArray(entry.data) || entry.data.length !== size) {
        throw new Error(`Card templates: a ${what} entry is malformed. Re-run the template maker.`);
      }
      const data = Float32Array.from(entry.data);
      if (!data.every(Number.isFinite)) throw new Error(`Card templates: a ${what} entry has bad numbers.`);
      if (!normaliseShape(data)) continue;
      seen.add(value);
      prepared.push({ value, data });
    }
    if (seen.size !== count) throw new Error(`Card templates: only ${seen.size} of ${count} ${what}s are present.`);
    return prepared;
  };
  const rankBank = prepare(bank.ranks, "rank", RANK_W * RANK_H, RANK_VALUES, "rank");
  // Quick-pass copies of every rank shape, packed into one array.
  const coarseSize = COARSE_W * COARSE_H;
  const coarseBank = new Float32Array(rankBank.length * coarseSize);
  rankBank.forEach((entry, n) => {
    const small = new Float32Array(coarseSize);
    coarsen(entry.data, small);
    coarseBank.set(small, n * coarseSize);
  });
  const coarseShape = new Float32Array(coarseSize);
  const coarseScore = new Float32Array(rankBank.length);
  const sortedScore = new Float32Array(rankBank.length);
  const rankTop = new Float32Array(RANK_VALUES * PER_RANK_KEPT); // best quick scores per rank
  const rankTopIndex = new Int32Array(RANK_VALUES * PER_RANK_KEPT);
  const shortlist = new Int32Array(rankBank.length);
  const suitBank = prepare(bank.suits, "suit", SUIT_W * SUIT_H, 4, "suit");

  // A patch is one flattened region of the card plus scratch space for it.
  const makePatch = (region, w, h) => ({
    region, w, h, n: w * h,
    r: new Float32Array(w * h), g: new Float32Array(w * h), b: new Float32Array(w * h),
    ink: new Float32Array(w * h), red: new Float32Array(w * h),
    mark: new Int16Array(w * h), // 0 = not ink, -1 = ink not yet labelled, >0 = shape number
    stack: new Int32Array(w * h),
  });
  const index = makePatch(REGION, PATCH_W, PATCH_H); // top-left corner: rank over small suit mark
  const lower = makePatch(LOWER_REGION, LOWER_W, LOWER_H); // lower part: the large suit mark
  const levels = new Uint16Array(256);
  const rankShape = new Float32Array(RANK_W * RANK_H);
  const suitShape = new Float32Array(SUIT_W * SUIT_H);
  const perValue = new Float32Array(RANK_VALUES);
  // The shapes from the first look, kept so the second look can be compared
  // with them directly instead of being matched against the whole bank again.
  const firstRankShape = new Float32Array(RANK_W * RANK_H);
  const firstSuitShape = new Float32Array(SUIT_W * SUIT_H);
  const alike = (p, q) => {
    let dot = 0;
    for (let i = 0; i < p.length; i++) dot += p[i] * q[i];
    return dot;
  };

  // Fill the patch's colour buffers with its region of the card, flattened.
  function sample(patch, image, map) {
    const { data, width, height } = image;
    const [a, b, c, d, e, f, g, h] = map;
    const { region, w, h: ph } = patch;
    let n = 0;
    for (let j = 0; j < ph; j++) {
      const v = region.v0 + ((j + 0.5) / ph) * (region.v1 - region.v0);
      for (let i = 0; i < w; i++) {
        const u = region.u0 + ((i + 0.5) / w) * (region.u1 - region.u0);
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
        patch.r[n] = data[q] * w00 + data[q + 4] * w10 + data[q2] * w01 + data[q2 + 4] * w11;
        patch.g[n] = data[q + 1] * w00 + data[q + 5] * w10 + data[q2 + 1] * w01 + data[q2 + 5] * w11;
        patch.b[n] = data[q + 2] * w00 + data[q + 6] * w10 + data[q2 + 2] * w01 + data[q2 + 6] * w11;
        n++;
      }
    }
  }

  // Turn the sampled colours into ink (0 = bare paper, 255 = solid ink) and
  // redness, both measured against this card's own paper colour so that a dim
  // picture or a colour cast from the room lighting cancels out. Returns the
  // ink threshold to use: about half of the darkest ink present, within limits.
  function toInk(patch) {
    const { n, r: R, g: G, b: B, ink, red } = patch;
    levels.fill(0);
    for (let i = 0; i < n; i++) {
      const r = R[i], g = G[i], b = B[i];
      levels[(r < g ? (r < b ? r : b) : g < b ? g : b) | 0]++;
    }
    // Paper colour = average of the brightest fifth of the region.
    let level = 255;
    for (let count = 0; level > 0; level--) {
      count += levels[level];
      if (count >= n * 0.2) break;
    }
    let paperR = 0, paperG = 0, paperB = 0, paperCount = 0;
    for (let i = 0; i < n; i++) {
      const r = R[i], g = G[i], b = B[i];
      if ((r < g ? (r < b ? r : b) : g < b ? g : b) >= level) {
        paperR += r; paperG += g; paperB += b; paperCount++;
      }
    }
    paperR = Math.max(1, paperR / paperCount);
    paperG = Math.max(1, paperG / paperCount);
    paperB = Math.max(1, paperB / paperCount);
    levels.fill(0);
    for (let i = 0; i < n; i++) {
      const r = R[i] / paperR;
      const g = G[i] / paperG;
      const b = B[i] / paperB;
      const lightest = r < g ? (r < b ? r : b) : g < b ? g : b;
      ink[i] = lightest >= 1 ? 0 : 255 * (1 - lightest);
      red[i] = 255 * (r - (g + b) / 2);
      levels[ink[i] | 0]++;
    }
    let darkest = 255;
    for (let count = 0; darkest > 0; darkest--) {
      count += levels[darkest];
      if (count >= n * 0.02) break;
    }
    return Math.min(110, Math.max(60, darkest * 0.45));
  }

  // Connected ink shapes in the patch (touching diagonally counts).
  function findShapes(patch, threshold) {
    const { w, h, n, ink, mark, stack } = patch;
    for (let i = 0; i < n; i++) mark[i] = ink[i] > threshold ? -1 : 0;
    const shapes = [];
    for (let i = 0; i < n; i++) {
      if (mark[i] !== -1) continue;
      const id = shapes.length + 1;
      let top = 0;
      stack[top++] = i;
      mark[i] = id;
      let area = 0, strong = 0, minX = w, maxX = 0, minY = h, maxY = 0, peak = 0;
      while (top > 0) {
        const k = stack[--top];
        const x = k % w;
        const y = (k - x) / w;
        area++;
        if (ink[k] >= MIN_INK) strong++;
        if (ink[k] > peak) peak = ink[k];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            const m = yy * w + xx;
            if (mark[m] === -1) { mark[m] = id; stack[top++] = m; }
          }
        }
      }
      shapes.push({ id, area, strong, minX, maxX, minY, maxY, w: maxX - minX + 1, h: maxY - minY + 1, peak });
    }
    return shapes;
  }

  // Average redness of the ink inside a box of a patch. With `id`, only that
  // shape's pixels count.
  function rednessOf(patch, box, id = 0) {
    const { w, ink, red, mark } = patch;
    let inkSum = 0, redSum = 0;
    for (let y = box.y0; y <= box.y1; y++) {
      for (let x = box.x0; x <= box.x1; x++) {
        const k = y * w + x;
        if (id ? mark[k] !== id : mark[k] <= 0) continue;
        inkSum += ink[k];
        redSum += ink[k] * red[k];
      }
    }
    return inkSum > 0 ? redSum / inkSum : 0;
  }

  // How wide a suit mark is just below its top, as a fraction of its widest
  // row: a spade is pointed there, a club round. Diagnostic only (see read()).
  // Returns -1 when the mark is too small to measure.
  function tipWidth(patch, box, id = 0) {
    const { w, mark } = patch;
    const height = box.y1 - box.y0 + 1;
    if (height < 12) return -1;
    const widthAt = (y) => {
      let count = 0;
      for (let x = box.x0; x <= box.x1; x++) {
        const k = y * w + x;
        if (id ? mark[k] === id : mark[k] > 0) count++;
      }
      return count;
    };
    let widest = 0;
    for (let y = box.y0; y <= box.y1; y++) widest = Math.max(widest, widthAt(y));
    if (widest < 6) return -1;
    return (widthAt(box.y0 + Math.round(0.12 * height)) + widthAt(box.y0 + Math.round(0.2 * height))) / (2 * widest);
  }

  // "Rise": going down from the top of a suit mark, the smallest amount its
  // width grows over a stretch of 12% of its height, as a fraction of its
  // widest row. A spade widens steadily from its point, so its rise is large
  // everywhere. A club has a round top lobe whose sides run nearly straight
  // down before the side lobes begin, so somewhere its rise is close to zero.
  // Returns NaN when the mark is too small to measure.
  function riseOf(patch, box, id = 0) {
    const { w, mark } = patch;
    const height = box.y1 - box.y0 + 1;
    if (height < 16) return NaN;
    const widths = new Float32Array(height);
    let widest = 0;
    for (let j = 0; j < height; j++) {
      let count = 0;
      const row = (box.y0 + j) * w;
      for (let x = box.x0; x <= box.x1; x++) {
        const k = row + x;
        if (id ? mark[k] === id : mark[k] > 0) count++;
      }
      widths[j] = count;
      if (count > widest) widest = count;
    }
    if (widest < 8) return NaN;
    const span = Math.max(2, Math.round(0.12 * height));
    let least = Infinity;
    for (let j = Math.round(0.08 * height); j <= Math.round(0.45 * height) && j + span < height; j++) {
      if (widths[j] < 0.28 * widest || widths[j + span] > 0.85 * widest) continue;
      least = Math.min(least, (widths[j + span] - widths[j]) / widest);
    }
    return least === Infinity ? NaN : least;
  }

  // Best-matching value in a bank, its lead over the best different value, and
  // that lead as a share of the largest lead those two shapes allow.
  const bestEntry = new Array(RANK_VALUES).fill(null);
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
    for (let value = 0; value < RANK_VALUES; value++) {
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

  // The rank bank is large, so it is searched in two passes: a quick comparison
  // at half resolution against every shape, then the full comparison against a
  // shortlist. The shortlist holds the best quick matches overall and the best
  // few for every rank, so the runner-up rank is always properly represented
  // and the lead is not flattered by leaving its best shapes out.
  function matchRank(shape) {
    if (exactSearch || !coarsen(shape, coarseShape)) return match(shape, rankBank, null);
    const count = rankBank.length;
    rankTop.fill(-2);
    for (let n = 0; n < count; n++) {
      let dot = 0;
      const base = n * coarseSize;
      for (let i = 0; i < coarseSize; i++) dot += coarseShape[i] * coarseBank[base + i];
      coarseScore[n] = dot;
      // Keep the best few per rank (a tiny insertion sort).
      const slot = rankBank[n].value * PER_RANK_KEPT;
      for (let k = 0; k < PER_RANK_KEPT; k++) {
        if (dot > rankTop[slot + k]) {
          for (let m = PER_RANK_KEPT - 1; m > k; m--) {
            rankTop[slot + m] = rankTop[slot + m - 1];
            rankTopIndex[slot + m] = rankTopIndex[slot + m - 1];
          }
          rankTop[slot + k] = dot;
          rankTopIndex[slot + k] = n;
          break;
        }
      }
    }
    sortedScore.set(coarseScore);
    sortedScore.sort();
    const cutoff = sortedScore[Math.max(0, count - OVERALL_KEPT)];
    let size = 0;
    for (let n = 0; n < count; n++) if (coarseScore[n] >= cutoff) shortlist[size++] = n;
    for (let k = 0; k < RANK_VALUES * PER_RANK_KEPT; k++) {
      if (rankTop[k] > -2 && coarseScore[rankTopIndex[k]] < cutoff) shortlist[size++] = rankTopIndex[k];
    }

    perValue.fill(-1);
    bestEntry.fill(null);
    for (let k = 0; k < size; k++) {
      const entry = rankBank[shortlist[k]];
      const template = entry.data;
      let dot = 0;
      for (let i = 0; i < template.length; i++) dot += shape[i] * template[i];
      if (dot > perValue[entry.value]) {
        perValue[entry.value] = dot;
        bestEntry[entry.value] = entry;
      }
    }
    let best = -1, bestScore = -1, runnerUp = -1;
    for (let value = 0; value < RANK_VALUES; value++) {
      if (perValue[value] > bestScore) {
        runnerUp = bestScore;
        bestScore = perValue[value];
        best = value;
      } else if (perValue[value] > runnerUp) {
        runnerUp = perValue[value];
      }
    }
    return { value: best, score: bestScore, lead: bestScore - Math.max(0, runnerUp), share: 1 };
  }

  const colourSet = (redness) => (redness > RED_SURE ? RED_SUITS : redness < BLACK_SURE ? BLACK_SUITS : null);

  const refuse = (reason, extra = {}) => ({
    card: -1, ok: false, reason, rankScore: 0, rankLead: 0, suitScore: 0, suitLead: 0, suitMargin: 0, redness: 0,
    bigSuit: -1, bigScore: 0, ...extra,
  });

  // Find the rank and the small suit mark among the ink shapes of the index
  // patch at one ink threshold. Returns their boxes, or { reason }.
  function locate(threshold) {
    const { mark, ink } = index;
    const shapes = findShapes(index, threshold).filter(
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
      const rank = { x0: seed.minX, x1: seed.maxX, y0: seed.minY, y1: seed.maxY, peak: seed.peak, strong: seed.strong };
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
          rank.strong += shape.strong;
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
        const suit = { x0: found.minX, x1: found.maxX, y0: found.minY, y1: found.maxY, peak: found.peak, strong: found.strong };
        // The stem of a spade or club can separate from its body by a hair.
        // Without it a spade looks like a club, so take in any small shape
        // sitting directly under the middle of the mark.
        for (const shape of shapes) {
          if (shape === found || used.has(shape.id)) continue;
          const centre = (shape.minX + shape.maxX) / 2;
          if (
            shape.minY > found.maxY - 0.1 * found.h && shape.minY - found.maxY <= 0.2 * found.h &&
            shape.h <= 0.45 * found.h && shape.w <= 0.7 * found.w && shape.maxY < PATCH_H - 1 &&
            centre > found.minX + 0.2 * found.w && centre < found.maxX - 0.2 * found.w
          ) {
            suit.x0 = Math.min(suit.x0, shape.minX);
            suit.x1 = Math.max(suit.x1, shape.maxX);
            suit.y1 = Math.max(suit.y1, shape.maxY);
            suit.peak = Math.max(suit.peak, shape.peak);
            suit.strong += shape.strong;
          }
        }
        return { rank, suit };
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
      const box = { x0: PATCH_W, x1: -1, y0: PATCH_H, y1: -1, peak: 0, strong: 0 };
      for (let y = yFrom; y <= yTo; y++) {
        for (let x = seed.minX; x <= seed.maxX; x++) {
          const k = y * PATCH_W + x;
          if (mark[k] !== seed.id) continue;
          if (x < box.x0) box.x0 = x;
          if (x > box.x1) box.x1 = x;
          if (y < box.y0) box.y0 = y;
          if (y > box.y1) box.y1 = y;
          if (ink[k] > box.peak) box.peak = ink[k];
          if (ink[k] >= MIN_INK) box.strong++;
        }
      }
      return box;
    };
    const rank = boxOf(seed.minY, waist - 1);
    const suit = boxOf(waist + 1, seed.maxY);
    if (rank.x1 < 0 || suit.x1 < 0 || rank.y1 - rank.y0 < 6 || suit.y1 - suit.y0 < 6) return { reason: "no suit mark found" };
    return { rank, suit, cut: true };
  }

  // One complete reading of the index patch at one ink threshold: find the
  // rank and small suit mark, then match each. Returns { reason } when it cannot.
  // `suitColour` overrides the red/black decision when the small mark's own
  // colour is unclear but the large mark's is not.
  function interpret(threshold, suitColour, isSecondLook = false) {
    const located = locate(threshold);
    if (located.reason) return located;
    const { rank: rankBox, suit: suitBox } = located;
    // A mark needs a real patch of solid ink, not a few dark specks, or it is
    // a washed-out ghost of itself.
    if (rankBox.strong < MIN_STRONG_PIXELS) return { reason: "rank washed out", located };
    if (suitBox.strong < MIN_STRONG_PIXELS) return { reason: "suit mark washed out", located };

    const redness = rednessOf(index, suitBox);
    const tip = tipWidth(index, suitBox);
    const rise = riseOf(index, suitBox);
    resampleBox(index.ink, PATCH_W, rankBox.x0, rankBox.y0, rankBox.x1, rankBox.y1, rankShape, RANK_W, RANK_H);
    resampleBox(index.ink, PATCH_W, suitBox.x0, suitBox.y0, suitBox.x1, suitBox.y1, suitShape, SUIT_W, SUIT_H);
    if (captured && !isSecondLook && !captured.rank) {
      captured.rank = toBytes(rankShape);
      captured.suit = toBytes(suitShape);
      captured.redness = redness;
      captured.cut = Boolean(located.cut);
    }
    if (!normaliseShape(rankShape) || !normaliseShape(suitShape)) return { reason: "blank shape", located };
    if (isSecondLook) {
      // Practically the same two shapes as the first look: same answer, no
      // need to search the bank again.
      if (alike(rankShape, firstRankShape) >= SAME_SHAPE && alike(suitShape, firstSuitShape) >= SAME_SHAPE) {
        return { located, unchanged: true };
      }
    } else {
      firstRankShape.set(rankShape);
      firstSuitShape.set(suitShape);
    }

    const rank = matchRank(rankShape);
    if (rank.value === DECOY) return { reason: "rank is not a whole character", located };
    const allowed = colourSet(redness) || suitColour || null;
    const suit = match(suitShape, suitBank, allowed);
    return {
      located, rank, suit, redness, tip, rise, coloured: Boolean(allowed),
      card: rank.value >= 0 && suit.value >= 0 ? rank.value * 4 + suit.value : -1,
    };
  }

  // The large suit mark lower on the card: a second, independent look at the
  // suit. Returns { value, score, lead, colour } for the most convincing
  // candidate shape, or null when there is none (cut off, covered, washed out).
  function largeSuitMark(image, map) {
    sample(lower, image, map);
    const threshold = toInk(lower);
    const candidates = findShapes(lower, threshold)
      .filter(
        (shape) =>
          shape.minX > 0 && shape.minY > 0 && shape.maxX < LOWER_W - 1 && shape.maxY < LOWER_H - 1 &&
          shape.h >= LOWER_H * 0.3 && shape.w >= LOWER_W * 0.18 && shape.strong >= 4 * MIN_STRONG_PIXELS
      )
      .sort((p, q) => q.area - p.area)
      .slice(0, 3);
    let best = null;
    for (const shape of candidates) {
      const box = { x0: shape.minX, x1: shape.maxX, y0: shape.minY, y1: shape.maxY };
      const colour = colourSet(rednessOf(lower, box, shape.id));
      if (!colour) continue;
      resampleBox(lower.ink, LOWER_W, box.x0, box.y0, box.x1, box.y1, suitShape, SUIT_W, SUIT_H);
      const raw = captured ? toBytes(suitShape) : null;
      if (!normaliseShape(suitShape)) continue;
      const result = match(suitShape, suitBank, colour);
      if (result.value >= 0 && (!best || result.score > best.score)) {
        if (captured) {
          captured.big = raw;
          captured.bigRedness = rednessOf(lower, box, shape.id);
        }
        best = { ...result, colour, tip: tipWidth(lower, box, shape.id), rise: riseOf(lower, box, shape.id) };
      }
    }
    return best;
  }

  // Raw shapes (ink 0..255, before normalising) from the first look at the card
  // being read; only filled when capture is on.
  let captured = null;
  const toBytes = (shape) => Uint8Array.from(shape, (value) => (value < 0 ? 0 : value > 255 ? 255 : Math.round(value)));

  let lastLocated = null;
  function read(image, quad) {
    lastLocated = null;
    captured = capture ? { rank: null, suit: null, big: null, redness: 0, bigRedness: 0, cut: false } : null;
    const reading = readCard(image, quad);
    if (captured && captured.rank) reading.shapes = captured;
    return reading;
  }

  function readCard(image, quad) {
    const cardWidth = Math.hypot(quad[1].x - quad[0].x, quad[1].y - quad[0].y);
    if (cardWidth < MIN_CARD_WIDTH) return refuse("card too small in the picture");
    const map = squareToQuad(quad);

    const big = largeSuitMark(image, map);
    const bigSure = big && big.score >= BIG_SUIT_SCORE && big.lead >= BIG_SUIT_MARGIN;

    sample(index, image, map);
    const base = toInk(index);
    // If the first threshold leaves the rank and suit stuck together, try harder ones.
    let first = null;
    let usedThreshold = base;
    for (const threshold of [base, Math.max(base + 30, 140), 185]) {
      first = interpret(threshold, bigSure ? big.colour : null);
      usedThreshold = threshold;
      if (!first.reason) break;
    }
    lastLocated = first.located || null;
    const bigInfo = { bigSuit: bigSure ? big.value : -1, bigScore: big ? big.score : 0 };
    if (first.reason) return refuse(first.reason, bigInfo);

    const result = {
      card: first.card,
      ok: false,
      reason: "",
      rankScore: first.rank.score,
      rankLead: first.rank.lead,
      suitScore: first.suit.score,
      suitLead: first.suit.share,
      suitMargin: first.suit.lead,
      redness: first.redness,
      ...bigInfo,
    };
    // The small mark alone is convincing only with a clear lead. When the large
    // mark is confidently the same suit, the two together are convincing.
    const suit = first.suit.value;
    const smallSure = first.suit.share >= MIN_SUIT_LEAD && first.suit.lead >= MIN_SUIT_MARGIN;
    const agrees = bigSure && big.value === suit;
    // Clubs and spades are too alike for shape-matching alone, so the large
    // mark also votes by its "rise". A vote for the matched suit confirms it; a
    // vote against it means the clues disagree and the card is refused.
    let riseVote = -1;
    if ((suit === 0 || suit === 3) && big && big.score >= BIG_SUIT_SCORE && !Number.isNaN(big.rise)) {
      riseVote = big.rise <= CLUB_RISE ? 0 : big.rise >= SPADE_RISE ? 3 : -1;
    }
    const riseFor = riseVote === suit;
    const riseAgainst = riseVote >= 0 && riseVote !== suit;
    // (The "tip width" below is kept for diagnosis only. It was tried as a
    // vote and withdrawn: its club and spade ranges overlap.)
    result.tip = first.tip;
    result.bigTip = big ? big.tip : -1;
    result.rise = first.rise;
    result.bigRise = big ? big.rise : NaN;
    if (result.card < 0) result.reason = "no match";
    else if (first.rank.score < (first.located.cut ? MIN_SCORE_AFTER_CUT : MIN_SCORE)) result.reason = "rank unclear";
    else if (first.rank.lead < MIN_LEAD) result.reason = "rank too close to another";
    else if (first.suit.score < MIN_SCORE) result.reason = "suit unclear";
    else if (!first.coloured) result.reason = "cannot tell red from black";
    else if ((bigSure && !agrees) || riseAgainst) result.reason = "the clues about the suit disagree";
    else if (!smallSure && !agrees && !riseFor) result.reason = "suit too close to another";
    else {
      // Second look at a lower ink threshold: the answer must not change.
      const second = interpret(usedThreshold * SECOND_LOOK, bigSure ? big.colour : null, true);
      if (second.reason || (!second.unchanged && second.card !== first.card)) {
        result.reason = "reading is not stable";
        // For diagnosis: what the second look said.
        result.secondLook = second.reason || "a different card";
      }
      else result.ok = true;
    }
    return result;
  }

  // For test pages: a copy of the flattened corner of the card just read, and
  // where the rank and suit were found in it.
  read.snapshot = () => ({
    width: PATCH_W, height: PATCH_H, ink: Float32Array.from(index.ink),
    rank: lastLocated && lastLocated.rank, suit: lastLocated && lastLocated.suit,
  });
  return read;
}

// Detector + reader together. process(image) returns
//   { quads, readings, hand, layout, detectMs, readMs, debug }
// quads is null when no row of five cards was found; hand is the five card
// integers left to right, or null when any card could not be read confidently.
export function createVision(bank, { debug = false, exactSearch = false, capture = false } = {}) {
  const detect = createDetector();
  const read = createReader(bank, { exactSearch, capture });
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
    let note = "";
    if (!readings.every((reading) => reading.ok)) hand = null;
    else if (new Set(hand).size !== 5) {
      // Every card passed, yet two came out the same: one of them is wrong.
      hand = null;
      note = "two cards read as the same card";
    }
    return {
      quads: found.quads, readings, hand, note, layout: found.layout,
      detectMs, readMs: performance.now() - start - detectMs, debug: found.debug,
    };
  };
}
