// Fast Jacks or Better advisor.
//
// engine.js answers a hand by enumerating ~2.6 million draws. This file gets
// the identical answer from precomputed tables in a few hundred operations.
//
// tables[k][index(S)] = sum of payouts over every five-card hand that contains
// the k-card set S. For a dealt hand H and a hold S (a subset of H), the draws
// we care about are the hands that contain S and none of the discards H \ S.
// Inclusion-exclusion over the discards gives that sum, and every term is a
// table entry for some subset of H, so it is a 32-entry Moebius transform.

import { handCategory, PAY_TABLES, DRAW_COUNTS } from "./engine.js";

// CHOOSE[n][k] = n choose k, for n 0..52 and k 0..5.
const CHOOSE = [];
for (let n = 0; n <= 52; n++) {
  CHOOSE[n] = new Int32Array(6);
  CHOOSE[n][0] = 1;
  for (let k = 1; k <= 5 && n > 0; k++) CHOOSE[n][k] = CHOOSE[n - 1][k - 1] + CHOOSE[n - 1][k];
}

const BITS = new Uint8Array(32);
for (let m = 1; m < 32; m++) BITS[m] = BITS[m >> 1] + (m & 1);

// A k-card set with cards c1 < c2 < ... < ck has index sum of CHOOSE[c_i][i]
// (the combinatorial number system), unique in 0 .. (52 choose k) - 1.
//
// Number types: a total over many hands can pass 2^31 when a custom payout is
// large (5,000 per coin for a pair already does), so the tables for 0 to 3
// cards, and every buffer of totals, hold 64-bit floats. Those represent whole
// numbers exactly up to 2^53, far above the largest possible total. The 4-card
// table sums at most 48 payouts and the 5-card table holds one, so 32-bit
// integers are enough there and keep the memory small.
export function checkPayTable(pay) {
  if (!pay || pay.length !== 10) throw new Error("A pay table is ten payouts, one per hand category.");
  for (const value of pay) {
    if (!Number.isInteger(value) || value < 0 || value > 5_000_000) {
      throw new Error(`Bad payout: ${value}. Payouts are whole numbers from 0 to 5,000,000.`);
    }
  }
}

export function buildTables(pay) {
  checkPayTable(pay);
  const tables = [];
  for (let k = 0; k <= 5; k++) tables.push(k <= 3 ? new Float64Array(CHOOSE[52][k]) : new Int32Array(CHOOSE[52][k]));
  const h = new Uint8Array(5);
  for (let a = 0; a < 52; a++)
    for (let b = a + 1; b < 52; b++)
      for (let c = b + 1; c < 52; c++)
        for (let d = c + 1; d < 52; d++)
          for (let e = d + 1; e < 52; e++) {
            const p = pay[handCategory(a, b, c, d, e)];
            if (p === 0) continue;
            h[0] = a; h[1] = b; h[2] = c; h[3] = d; h[4] = e;
            for (let m = 0; m < 32; m++) {
              let k = 0;
              let index = 0;
              for (let j = 0; j < 5; j++) if ((m >> j) & 1) index += CHOOSE[h[j]][++k];
              tables[k][index] += p;
            }
          }
  return tables;
}

// Fill out[mask] with the exact sum of payouts over all draws when holding the
// cards of `sorted` (ascending) selected by mask. Same quantity as `total` in
// engine.js analyzeHand. `out` must be a Float64Array(32) or a plain array: a
// 32-bit integer buffer would silently wrap on large payouts.
export function holdTotals(tables, sorted, out) {
  if (out instanceof Int32Array || out instanceof Float32Array) throw new Error("holdTotals needs a Float64Array(32) for its totals.");
  for (let m = 0; m < 32; m++) {
    let k = 0;
    let index = 0;
    for (let j = 0; j < 5; j++) if ((m >> j) & 1) index += CHOOSE[sorted[j]][++k];
    out[m] = tables[k][index];
  }
  for (let bit = 1; bit < 32; bit <<= 1)
    for (let m = 0; m < 32; m++) if ((m & bit) === 0) out[m] -= out[m | bit];
  return out;
}

// Long-run return of perfect play: average of the best hold's value over all
// 2,598,960 possible deals. 1.0 would be break-even.
export function fullReturn(pay, tables = buildTables(pay)) {
  const totals = new Float64Array(32);
  const sorted = new Uint8Array(5);
  let sum = 0;
  for (let a = 0; a < 52; a++)
    for (let b = a + 1; b < 52; b++)
      for (let c = b + 1; c < 52; c++)
        for (let d = c + 1; d < 52; d++)
          for (let e = d + 1; e < 52; e++) {
            sorted[0] = a; sorted[1] = b; sorted[2] = c; sorted[3] = d; sorted[4] = e;
            holdTotals(tables, sorted, totals);
            let best = 0;
            for (let m = 0; m < 32; m++) {
              const ev = totals[m] / DRAW_COUNTS[5 - BITS[m]];
              if (ev > best) best = ev;
            }
            sum += best;
          }
  return sum / CHOOSE[52][5];
}

// Build once (a fraction of a second), then ask as often as you like.
//   const advisor = createAdvisor(PAY_TABLES["9/6"]);
//   advisor.best([c0, c1, c2, c3, c4]) -> { mask, hold, ev }
//   advisor.all(hand)                  -> all 32 holds, best first
// mask bit i / hold[i] refer to hand[i] in the order the hand was given.
export function createAdvisor(pay = PAY_TABLES["9/6"]) {
  const tables = buildTables(pay);
  const totals = new Float64Array(32);
  const sorted = new Uint8Array(5);
  const position = new Uint8Array(5); // position[j] = index in `hand` of sorted[j]
  const evs = new Float64Array(32); // indexed by mask in the caller's order

  function compute(hand) {
    if (!hand || hand.length !== 5) throw new Error("A hand is exactly five cards.");
    for (let i = 0; i < 5; i++) {
      const card = hand[i];
      if (!Number.isInteger(card) || card < 0 || card > 51) throw new Error(`Bad card: ${card}`);
      let j = i;
      while (j > 0 && sorted[j - 1] > card) {
        sorted[j] = sorted[j - 1];
        position[j] = position[j - 1];
        j--;
      }
      if (j > 0 && sorted[j - 1] === card) throw new Error("Duplicate card in hand.");
      sorted[j] = card;
      position[j] = i;
    }
    holdTotals(tables, sorted, totals);
    for (let m = 0; m < 32; m++) {
      let original = 0;
      for (let j = 0; j < 5; j++) if ((m >> j) & 1) original |= 1 << position[j];
      evs[original] = totals[m] / DRAW_COUNTS[5 - BITS[m]];
    }
  }

  function option(hand, mask) {
    const hold = [];
    const held = [];
    for (let i = 0; i < 5; i++) {
      const keep = ((mask >> i) & 1) === 1;
      hold.push(keep);
      if (keep) held.push(hand[i]);
    }
    return { mask, hold, held, ev: evs[mask] };
  }

  // Same ordering rule as engine.js: higher value first, then more cards held.
  const better = (m, n) => evs[m] > evs[n] || (evs[m] === evs[n] && BITS[m] > BITS[n]);

  return {
    best(hand) {
      compute(hand);
      let bestMask = 0;
      for (let m = 1; m < 32; m++) if (better(m, bestMask)) bestMask = m;
      return option(hand, bestMask);
    },
    all(hand) {
      compute(hand);
      const masks = Array.from({ length: 32 }, (_, m) => m);
      masks.sort((m, n) => (better(m, n) ? -1 : better(n, m) ? 1 : 0));
      return masks.map((m) => option(hand, m));
    },
  };
}
