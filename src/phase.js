// Reads the words on a video poker screen around the five cards, to tell
// whether the machine is waiting for the player to choose holds.
//
// Pure functions over { data: Uint8ClampedArray (RGBA), width, height }.
//
//   readPhase(image, quads) -> { phase, words, payTable, reason }
//     phase "waiting"  a DRAW label (or "hold cards") is on screen
//           "blocked"  the screen says it is not a decision moment: DEAL,
//                      GAME OVER, a double-up banner or INSERT CREDITS
//                      (Whether a pay table sits above the cards is reported as
//                      payTable but does not block: tried as a rule, it wrongly
//                      blocked every multi-hand layout and caught few help pages.)
//           "unknown"  nothing readable either way (blank buttons, cropped
//                      picture, text too small). The app carries on as before.
//
// How: these screens use flat colours, so text is whatever differs from the
// background colour around it. Regions above and below the card row are
// flattened using the row's own corners. In each, pixels far from the commonest
// colour are "ink". Small ink shapes are letters; a large one is a button or
// panel, and inside it the same test is repeated against the button's own face
// colour. Letters on a line are joined into words, each word is stretched to a
// standard size and compared with stored words drawn in many typefaces.

import { squareToQuad, resampleBox, normaliseShape } from "./vision.js";

export const WORDS_VERSION = 1;
export const WORD_W = 48;
export const WORD_H = 16;

// A word is believed when it matches well and beats the best different word,
// or matches less well (blurred text) but beats the other words by a lot.
const MIN_WORD_SCORE = 0.78;
const MIN_WORD_LEAD = 0.08;
const BLURRED_WORD_SCORE = 0.6;
const BLURRED_WORD_LEAD = 0.18;
const INK_DISTANCE = 48; // colour difference (0..255) that counts as ink
const MIN_LETTER = 5; // letters shorter than this many pixels are unreadable
// A pay table shows as many characters, or (when they are too blurred to count)
// as one big framed block. A help or attract page has neither above the cards.
const PAY_TABLE_LETTERS = 60;
const PAY_TABLE_BLOCK = 0.25; // a block whose outline covers this much of the area above the cards
const WORD_GAP = 0.32; // letters closer than this fraction of their height belong to one word

// Words that decide the phase. Everything else in the bank is there so that
// other screen words ("BET MAX", "OPTIONS") have something better to match.
// Two-word labels are stored as phrases too, because tight lettering can run
// the words together.
const WAITING_WORDS = new Set(["DRAW", "HOLD CARDS", "THEN DRAW"]);
const BLOCKING_WORDS = new Set([
  "DEAL", "DOUBLE", "PICK", "INSERT", "DEALING", "DRAWING",
  "GAME OVER", "DOUBLE UP", "INSERT CREDITS", "PRESS DEAL",
]);

export function createPhaseReader(bank) {
  if (!bank || bank.version !== WORDS_VERSION || bank.w !== WORD_W || bank.h !== WORD_H || !Array.isArray(bank.words || [])) {
    throw new Error("Word templates are missing or out of date. Re-run the word maker.");
  }
  const entries = [];
  for (const entry of bank.words || []) {
    if (typeof entry.word !== "string" || !Array.isArray(entry.data) || entry.data.length !== WORD_W * WORD_H) {
      throw new Error("Word templates: a malformed entry.");
    }
    const data = Float32Array.from(entry.data);
    if (normaliseShape(data)) entries.push({ word: entry.word, aspect: entry.aspect, data });
  }
  if (typeof bank.packed === "string") {
    // Compact form: every shape as bytes, one after another, in base64.
    const raw = typeof atob === "function" ? Uint8Array.from(atob(bank.packed), (ch) => ch.charCodeAt(0)) : Uint8Array.from(Buffer.from(bank.packed, "base64"));
    const size = WORD_W * WORD_H;
    bank.index.forEach(([word, aspect], n) => {
      const data = Float32Array.from(raw.subarray(n * size, (n + 1) * size));
      if (normaliseShape(data)) entries.push({ word, aspect, data });
    });
  }

  // Scratch space, grown as needed.
  let capacity = 0;
  let R, G, B, distance, ink, mark, stack, owner;
  const histogram = new Uint32Array(4096);
  const shape = new Float32Array(WORD_W * WORD_H);
  function reserve(n) {
    if (n <= capacity) return;
    capacity = n;
    R = new Uint8Array(n); G = new Uint8Array(n); B = new Uint8Array(n);
    distance = new Uint8Array(n); ink = new Float32Array(n);
    mark = new Int32Array(n); stack = new Int32Array(n); owner = new Int32Array(n);
  }

  // Flatten the rectangle u0..u1 (in row widths) by v0..v1 (in card heights),
  // measured from the top-left of the first card, into R/G/B at w x h.
  // Returns false when most of it falls outside the picture.
  function sample(image, map, u0, u1, v0, v1, w, h) {
    const { data, width, height } = image;
    const [a, b, c, d, e, f, g, hh] = map;
    let n = 0;
    let outside = 0;
    for (let j = 0; j < h; j++) {
      const v = v0 + ((j + 0.5) / h) * (v1 - v0);
      for (let i = 0; i < w; i++) {
        const u = u0 + ((i + 0.5) / w) * (u1 - u0);
        const den = g * u + hh * v + 1;
        const px = (a * u + b * v + c) / den;
        const py = (d * u + e * v + f) / den;
        if (!(px >= 0 && py >= 0 && px <= width - 1 && py <= height - 1)) {
          outside++;
          R[n] = G[n] = B[n] = 0;
          mark[n] = -2; // outside the picture
          n++;
          continue;
        }
        const q = (Math.round(py) * width + Math.round(px)) * 4;
        R[n] = data[q];
        G[n] = data[q + 1];
        B[n] = data[q + 2];
        mark[n] = 0;
        n++;
      }
    }
    return outside < 0.4 * w * h;
  }

  // The commonest colour among the given pixels (all pixels of the region when
  // `members` is null), as [r, g, b].
  function commonColour(n, members) {
    histogram.fill(0);
    const count = members ? members.length : n;
    for (let k = 0; k < count; k++) {
      const i = members ? members[k] : k;
      if (!members && mark[i] === -2) continue;
      histogram[((R[i] >> 4) << 8) | ((G[i] >> 4) << 4) | (B[i] >> 4)]++;
    }
    let best = 0;
    for (let bin = 1; bin < 4096; bin++) if (histogram[bin] > histogram[best]) best = bin;
    let r = 0, g = 0, b = 0, total = 0;
    for (let k = 0; k < count; k++) {
      const i = members ? members[k] : k;
      if (!members && mark[i] === -2) continue;
      if ((((R[i] >> 4) << 8) | ((G[i] >> 4) << 4) | (B[i] >> 4)) !== best) continue;
      r += R[i]; g += G[i]; b += B[i]; total++;
    }
    return total ? [r / total, g / total, b / total] : [0, 0, 0];
  }

  // Connected shapes of pixels whose `distance` exceeds INK_DISTANCE, among
  // pixels where allowed(i) is true. Labels them in `mark` from firstId up.
  function shapesOf(w, h, firstId, allowed) {
    const found = [];
    for (let start = 0; start < w * h; start++) {
      if (mark[start] !== 0 || distance[start] <= INK_DISTANCE || !allowed(start)) continue;
      const id = firstId + found.length;
      let top = 0;
      stack[top++] = start;
      mark[start] = id;
      const pixels = [];
      let minX = w, maxX = 0, minY = h, maxY = 0;
      while (top > 0) {
        const k = stack[--top];
        pixels.push(k);
        const x = k % w;
        const y = (k - x) / w;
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
            if (mark[m] === 0 && distance[m] > INK_DISTANCE && allowed(m)) { mark[m] = id; stack[top++] = m; }
          }
        }
      }
      found.push({ id, pixels, minX, maxX, minY, maxY, w: maxX - minX + 1, h: maxY - minY + 1 });
    }
    return found;
  }

  const colourDistance = (i, colour) =>
    Math.max(Math.abs(R[i] - colour[0]), Math.abs(G[i] - colour[1]), Math.abs(B[i] - colour[2]));

  // Every letter-sized ink shape in the sampled region, with `ink` filled in
  // for its pixels. `maxLetter` is the tallest a letter may be, in pixels.
  //
  // Works from the outside in: whatever differs from the commonest colour is
  // ink. Small ink shapes are letters. A large one (the screen itself when the
  // room is in view, a button, a panel) is searched again against its own
  // commonest colour, up to three levels deep: room > screen > button > label.
  function findLetters(w, h, maxLetter) {
    const n = w * h;
    ink.fill(0, 0, n);
    owner.fill(0, 0, n);
    const letters = [];
    let coverage = 0; // largest share of the region spanned by one block's outline
    let nextId = 1;
    // Text is a shape of letter height that is not a solid block: one letter,
    // or several letters that blur has run together. A solid, wide shape of
    // the same height is a button or bar, and is searched for text inside it.
    const isLetter = (s) => {
      if (s.h < MIN_LETTER || s.h > maxLetter || s.pixels.length < 8 || s.w > 9 * s.h) return false;
      const solid = s.pixels.length / (s.w * s.h) >= 0.8;
      return !(solid && s.w >= 2.5 * s.h && s.pixels.length >= 150);
    };

    // members: the pixels to search (null = the whole region); group: the
    // number that marks them in `owner` (0 = whole region).
    const scan = (members, group, depth) => {
      const face = commonColour(n, members);
      if (members) {
        for (const k of members) {
          mark[k] = 0;
          distance[k] = Math.min(255, colourDistance(k, face));
        }
      } else {
        for (let i = 0; i < n; i++) distance[i] = mark[i] === -2 ? 0 : Math.min(255, colourDistance(i, face));
      }
      const found = shapesOf(w, h, nextId, (i) => owner[i] === group);
      nextId += found.length;
      for (const blob of found) {
        if (isLetter(blob)) {
          for (const k of blob.pixels) ink[k] = distance[k];
          letters.push({ ...blob, panel: group });
        }
      }
      // Pixels of this level that are not part of any shape are finished with.
      if (members) for (const k of members) if (mark[k] === 0) mark[k] = -1;
      if (depth >= 3) return;
      for (const blob of found) {
        if (isLetter(blob) || blob.pixels.length < 60 || blob.h < MIN_LETTER + 2) continue;
        coverage = Math.max(coverage, (blob.w * blob.h) / n);
        for (const k of blob.pixels) owner[k] = blob.id;
        scan(blob.pixels, blob.id, depth + 1);
      }
    };
    scan(null, 0, 0);
    return { letters, coverage };
  }

  // Join letters on the same line (and the same panel) into words.
  function joinWords(letters) {
    const lines = [];
    for (const letter of letters.slice().sort((p, q) => p.minX - q.minX)) {
      const cy = (letter.minY + letter.maxY) / 2;
      let line = null;
      for (const candidate of lines) {
        if (candidate.panel !== letter.panel) continue;
        const ratio = letter.h / candidate.h;
        if (Math.abs(cy - candidate.cy) < 0.45 * candidate.h && ratio > 0.55 && ratio < 1.8) { line = candidate; break; }
      }
      if (!line) {
        line = { panel: letter.panel, cy, h: letter.h, letters: [] };
        lines.push(line);
      }
      line.letters.push(letter);
      line.h = Math.max(line.h, letter.h);
    }
    const words = [];
    for (const line of lines) {
      let current = null;
      for (const letter of line.letters) {
        if (current && letter.minX - current.maxX <= WORD_GAP * line.h) {
          current.maxX = Math.max(current.maxX, letter.maxX);
          current.minY = Math.min(current.minY, letter.minY);
          current.maxY = Math.max(current.maxY, letter.maxY);
          current.count++;
        } else {
          current = { minX: letter.minX, maxX: letter.maxX, minY: letter.minY, maxY: letter.maxY, count: 1 };
          words.push(current);
        }
      }
    }
    return words;
  }

  let trace = null; // filled with every word candidate when readPhase is asked to explain itself

  // The stored word that best matches one found word, or null.
  function recognise(word, w) {
    const width = word.maxX - word.minX + 1;
    const height = word.maxY - word.minY + 1;
    if (height < MIN_LETTER || width < 2 * height * 0.5) return null;
    resampleBox(ink, w, word.minX, word.minY, word.maxX, word.maxY, shape, WORD_W, WORD_H);
    if (!normaliseShape(shape)) return null;
    const aspect = width / height;
    const best = new Map();
    for (const entry of entries) {
      const ratio = aspect / entry.aspect;
      if (ratio < 0.6 || ratio > 1.65) continue;
      let dot = 0;
      for (let i = 0; i < shape.length; i++) dot += shape[i] * entry.data[i];
      if (dot > (best.get(entry.word) ?? -1)) best.set(entry.word, dot);
    }
    let top = null, topScore = -1, runnerUp = -1;
    for (const [name, score] of best) {
      if (score > topScore) { runnerUp = topScore; topScore = score; top = name; }
      else if (score > runnerUp) runnerUp = score;
    }
    const lead = topScore - Math.max(0, runnerUp);
    const accepted = Boolean(top) && ((topScore >= MIN_WORD_SCORE && lead >= MIN_WORD_LEAD) || (topScore >= BLURRED_WORD_SCORE && lead >= BLURRED_WORD_LEAD));
    if (trace) trace.push({ best: top, score: +topScore.toFixed(2), lead: +(topScore - Math.max(0, runnerUp)).toFixed(2), width, height, letters: word.count, accepted });
    return accepted ? { word: top, score: topScore, height } : null;
  }

  // One flattened region: its recognised words (when wanted), how many letters
  // it holds and how much of it one framed block covers. Null when the region
  // is mostly outside the picture.
  function readRegion(image, map, u0, u1, v0, v1, scaleU, scaleV, wantWords) {
    const w = Math.max(16, Math.round((u1 - u0) * scaleU));
    const h = Math.max(8, Math.round((v1 - v0) * scaleV));
    reserve(w * h);
    if (!sample(image, map, u0, u1, v0, v1, w, h)) return null;
    const { letters, coverage } = findLetters(w, h, Math.max(12, 0.22 * scaleV));
    const words = [];
    if (wantWords) {
      // Adjacent words on a line are also tried as one phrase.
      const found = joinWords(letters);
      for (const word of found) {
        const match = recognise(word, w);
        if (match) words.push(match.word);
      }
    }
    return { words, letters: letters.length, coverage };
  }

  return function readPhase(image, quads, explain = false) {
    trace = explain ? [] : null;
    // The whole row as one frame: u runs across the five cards, v down a card.
    const row = [quads[0][0], quads[4][1], quads[4][2], quads[0][3]];
    const map = squareToQuad(row);
    const rowWidth = Math.hypot(row[1].x - row[0].x, row[1].y - row[0].y);
    const cardHeight = Math.hypot(row[3].x - row[0].x, row[3].y - row[0].y);
    // Work at about the picture's own resolution, within limits.
    const zoom = Math.min(1, 640 / rowWidth);
    const scaleU = rowWidth * zoom;
    const scaleV = cardHeight * zoom;

    // Under the cards: the buttons and the status line.
    const below = readRegion(image, map, -0.22, 1.22, 1.02, 1.95, scaleU, scaleV, true);
    // Just above the cards: the banner (hand name, or a double-up notice).
    const banner = readRegion(image, map, -0.22, 1.22, -0.8, -0.04, scaleU, scaleV, true);
    // (The pay table higher up is not read: it does not affect the decision, and
    // skipping it saves about a third of the work.)
    const table = null;

    const words = new Set([...(below ? below.words : []), ...(banner ? banner.words : [])]);
    const has = (word) => words.has(word);
    const payTable = table ? table.letters >= PAY_TABLE_LETTERS || table.coverage >= PAY_TABLE_BLOCK : null;
    const result = { phase: "unknown", words: [...words], payTable, reason: "" };
    if (trace) {
      result.candidates = trace;
      result.tableLetters = table ? table.letters : null;
      result.tableBlock = table ? +table.coverage.toFixed(2) : null;
      result.scale = +zoom.toFixed(2);
    }

    const waitingBy = [...words].filter((word) => WAITING_WORDS.has(word));
    if (has("HOLD") && has("CARDS")) waitingBy.push("HOLD CARDS");
    const blockedBy = [...words].filter((word) => BLOCKING_WORDS.has(word));
    if (has("GAME") && has("OVER")) blockedBy.push("GAME OVER");
    if (blockedBy.length > 0 && waitingBy.length === 0) {
      result.phase = "blocked";
      result.reason = "the screen shows " + blockedBy.join(", ");
    } else if (blockedBy.length > 0) {
      result.reason = "conflicting labels: " + [...waitingBy, ...blockedBy].join(", ");
    } else if (waitingBy.length > 0) {
      result.phase = "waiting";
      result.reason = "the screen shows " + waitingBy.join(", ");
    }
    return result;
  };
}
