// Jacks or Better strategy engine.
//
// A card is an integer 0..51: card = rank * 4 + suit.
//   rank 0..12 = 2,3,4,5,6,7,8,9,T,J,Q,K,A
//   suit 0..3  = clubs, diamonds, hearts, spades
//
// analyzeHand() is exact: for each of the 32 ways to hold a subset of the five
// dealt cards it enumerates every possible draw from the remaining 47 cards and
// averages the payout. No strategy chart, no approximation.

export const RANKS = "23456789TJQKA";
export const SUITS = "cdhs";

export const NOTHING = 0;
export const JACKS_OR_BETTER = 1;
export const TWO_PAIR = 2;
export const THREE_OF_A_KIND = 3;
export const STRAIGHT = 4;
export const FLUSH = 5;
export const FULL_HOUSE = 6;
export const FOUR_OF_A_KIND = 7;
export const STRAIGHT_FLUSH = 8;
export const ROYAL_FLUSH = 9;

export const HAND_NAMES = [
  "Nothing",
  "Jacks or Better",
  "Two Pair",
  "Three of a Kind",
  "Straight",
  "Flush",
  "Full House",
  "Four of a Kind",
  "Straight Flush",
  "Royal Flush",
];

// Payout per coin bet, indexed by hand category, assuming max coins (which is
// what makes the royal flush pay 800 per coin instead of 250).
// Pass royal = 250 for a bet of fewer than five coins.
export function makePayTable(fullHouse, flush, royal = 800) {
  return [0, 1, 2, 3, 4, flush, fullHouse, 25, 50, royal];
}

// Machines are named "full house pay / flush pay". 9/6 is "full pay".
export const PAY_TABLES = {
  "9/6": makePayTable(9, 6),
  "9/5": makePayTable(9, 5),
  "8/6": makePayTable(8, 6),
  "8/5": makePayTable(8, 5),
  "7/5": makePayTable(7, 5),
  "6/5": makePayTable(6, 5),
};

const POPCOUNT = new Uint8Array(1 << 13);
for (let i = 1; i < POPCOUNT.length; i++) POPCOUNT[i] = POPCOUNT[i >> 1] + (i & 1);

const ROYAL_MASK = 0b1111100000000; // T J Q K A
const WHEEL_MASK = 0b1000000001111; // A 2 3 4 5
const JACK_BIT = 1 << 9;

// Category (0..9) of a five-card hand. Arguments in any order.
export function handCategory(c0, c1, c2, c3, c4) {
  const r0 = c0 >> 2;
  const b0 = 1 << r0;
  const b1 = 1 << (c1 >> 2);
  const b2 = 1 << (c2 >> 2);
  const b3 = 1 << (c3 >> 2);
  const b4 = 1 << (c4 >> 2);
  const mask = b0 | b1 | b2 | b3 | b4; // which ranks appear
  const distinct = POPCOUNT[mask];

  if (distinct === 5) {
    const s = c0 & 3;
    const flush = s === (c1 & 3) && s === (c2 & 3) && s === (c3 & 3) && s === (c4 & 3);
    // Five distinct ranks are a straight when the bits are consecutive.
    const straight = mask === WHEEL_MASK || mask / (mask & -mask) === 31;
    if (straight) {
      if (!flush) return STRAIGHT;
      return mask === ROYAL_MASK ? ROYAL_FLUSH : STRAIGHT_FLUSH;
    }
    return flush ? FLUSH : NOTHING;
  }

  const odd = b0 ^ b1 ^ b2 ^ b3 ^ b4; // ranks appearing an odd number of times
  if (distinct === 4) {
    // One pair: the paired rank is the one that cancelled out of `odd`.
    return (mask ^ odd) >= JACK_BIT ? JACKS_OR_BETTER : NOTHING;
  }
  if (distinct === 3) {
    // Two pair leaves one odd rank (the kicker); trips leaves three.
    return POPCOUNT[odd] === 1 ? TWO_PAIR : THREE_OF_A_KIND;
  }
  // Two distinct ranks: 4+1 or 3+2. Count how many cards share c0's rank.
  const n =
    1 + ((c1 >> 2) === r0) + ((c2 >> 2) === r0) + ((c3 >> 2) === r0) + ((c4 >> 2) === r0);
  return n === 1 || n === 4 ? FOUR_OF_A_KIND : FULL_HOUSE;
}

function choose(n, k) {
  let result = 1;
  for (let i = 1; i <= k; i++) result = (result * (n - k + i)) / i;
  return result;
}

// Number of ways to draw n replacement cards from the 47 unseen cards.
export const DRAW_COUNTS = [0, 1, 2, 3, 4, 5].map((n) => choose(47, n));

// Sum of payouts over every way to complete `held` to five cards from `deck`.
function drawTotal(held, deck, pay) {
  const n = deck.length;
  let total = 0;
  switch (held.length) {
    case 5:
      return pay[handCategory(held[0], held[1], held[2], held[3], held[4])];
    case 4: {
      const [h0, h1, h2, h3] = held;
      for (let a = 0; a < n; a++) total += pay[handCategory(h0, h1, h2, h3, deck[a])];
      return total;
    }
    case 3: {
      const [h0, h1, h2] = held;
      for (let a = 0; a < n; a++)
        for (let b = a + 1; b < n; b++) total += pay[handCategory(h0, h1, h2, deck[a], deck[b])];
      return total;
    }
    case 2: {
      const [h0, h1] = held;
      for (let a = 0; a < n; a++)
        for (let b = a + 1; b < n; b++)
          for (let c = b + 1; c < n; c++)
            total += pay[handCategory(h0, h1, deck[a], deck[b], deck[c])];
      return total;
    }
    case 1: {
      const h0 = held[0];
      for (let a = 0; a < n; a++)
        for (let b = a + 1; b < n; b++)
          for (let c = b + 1; c < n; c++)
            for (let d = c + 1; d < n; d++)
              total += pay[handCategory(h0, deck[a], deck[b], deck[c], deck[d])];
      return total;
    }
    default: {
      for (let a = 0; a < n; a++)
        for (let b = a + 1; b < n; b++)
          for (let c = b + 1; c < n; c++)
            for (let d = c + 1; d < n; d++)
              for (let e = d + 1; e < n; e++)
                total += pay[handCategory(deck[a], deck[b], deck[c], deck[d], deck[e])];
      return total;
    }
  }
}

// Analyze a dealt hand (array of five distinct card integers).
//
// Returns { current, best, options } where options is all 32 holds sorted best
// first. Each option is:
//   mask  - bit i set means "hold hand[i]"
//   hold  - the same as five booleans, in the order the hand was given
//   total - sum of payouts over all draws (exact integer)
//   ev    - expected payout per coin bet
export function analyzeHand(hand, pay = PAY_TABLES["9/6"]) {
  if (!Array.isArray(hand) || hand.length !== 5) throw new Error("A hand is exactly five cards.");
  const seen = new Set();
  for (const card of hand) {
    if (!Number.isInteger(card) || card < 0 || card > 51) throw new Error(`Bad card: ${card}`);
    if (seen.has(card)) throw new Error(`Duplicate card: ${cardName(card)}`);
    seen.add(card);
  }

  const deck = [];
  for (let card = 0; card < 52; card++) if (!seen.has(card)) deck.push(card);

  const options = [];
  for (let mask = 0; mask < 32; mask++) {
    const held = [];
    const hold = [];
    for (let i = 0; i < 5; i++) {
      const keep = ((mask >> i) & 1) === 1;
      hold.push(keep);
      if (keep) held.push(hand[i]);
    }
    const total = drawTotal(held, deck, pay);
    options.push({ mask, hold, held, total, ev: total / DRAW_COUNTS[5 - held.length] });
  }
  // Best first. On an exact tie prefer holding more cards (less variance).
  options.sort((x, y) => y.ev - x.ev || y.held.length - x.held.length);

  return {
    current: handCategory(hand[0], hand[1], hand[2], hand[3], hand[4]),
    best: options[0],
    options,
  };
}

// "As", "Td", "10h", "2c" -> card integer. Case-insensitive.
export function parseCard(text) {
  const t = String(text).trim().toUpperCase().replace(/^10/, "T");
  const rank = RANKS.indexOf(t[0]);
  const suit = SUITS.indexOf((t[1] || "").toLowerCase());
  if (t.length !== 2 || rank < 0 || suit < 0) throw new Error(`Can't read card "${text}"`);
  return rank * 4 + suit;
}

export function cardName(card) {
  return RANKS[card >> 2] + SUITS[card & 3];
}
