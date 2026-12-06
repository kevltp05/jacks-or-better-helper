// Original SVG card drawings, shared by the practice screen (which shows them)
// and the camera app's tools (which learn what they look like).
//
// The corner index uses Arial Bold: its digits all sit on the baseline, which
// keeps the rank and the suit mark in two cleanly separate boxes.
import { RANKS, cardName } from "./engine.js";

export const ART_W = 200;
export const ART_H = 280;

const RED = "#cf1a26";
const BLACK = "#15171c";
const XMLNS = 'xmlns="http://www.w3.org/2000/svg"';

const SUIT_SHAPES = [
  // clubs
  '<circle cx="50" cy="27" r="21"/><circle cx="27" cy="59" r="21"/><circle cx="73" cy="59" r="21"/>' +
    '<path d="M45 52 C46 74 42 87 32 97 L68 97 C58 87 54 74 55 52 Z"/>',
  // diamonds
  '<path d="M50 3 L89 50 L50 97 L11 50 Z"/>',
  // hearts
  '<path d="M50 92 C18 64 5 47 5 30 C5 16 16 7 28 7 C38 7 46 13 50 22 C54 13 62 7 72 7 C84 7 95 16 95 30 C95 47 82 64 50 92 Z"/>',
  // spades
  '<path d="M50 4 C82 32 95 47 95 62 C95 75 85 84 73 84 C65 84 58 80 54 73 C55 83 59 91 67 97 L33 97 C41 91 45 83 46 73 C42 80 35 84 27 84 C15 84 5 75 5 62 C5 47 18 32 50 4 Z"/>',
];

const colourOf = (suit) => (suit === 1 || suit === 2 ? RED : BLACK);

function suitShape(suit, x, y, size) {
  return `<g transform="translate(${x} ${y}) scale(${size / 100})" fill="${colourOf(suit)}">${SUIT_SHAPES[suit]}</g>`;
}

// Rank occupies roughly x 12..58, y 19..62; suit mark x 14..56, y 72..114.
function cornerIndex(rank, suit) {
  const label = RANKS[rank] === "T" ? "10" : RANKS[rank];
  const squeeze = label === "10" ? ' textLength="46" lengthAdjust="spacingAndGlyphs"' : "";
  return (
    `<text x="35" y="62" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" ` +
    `font-weight="700" font-size="60" fill="${colourOf(suit)}"${squeeze}>${label}</text>` +
    suitShape(suit, 14, 72, 42)
  );
}

// Layout follows what video poker machines do: one index (rank over a small
// suit mark) in the top-left corner only, and one large suit mark low on the
// card. Face cards add a framed letter in the upper right instead of a portrait.
export function cardFaceSvg(card) {
  const rank = card >> 2;
  const suit = card & 3;
  const colour = colourOf(suit);
  let extra = "";
  if (rank >= 9 && rank <= 11) {
    extra =
      `<rect x="98" y="22" width="80" height="112" rx="8" fill="none" stroke="${colour}" stroke-width="4"/>` +
      `<text x="138" y="104" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" ` +
      `font-weight="700" font-size="72" fill="${colour}">${RANKS[rank]}</text>`;
  }
  return (
    `<svg ${XMLNS} viewBox="0 0 ${ART_W} ${ART_H}" role="img" aria-label="${cardName(card)}">` +
    `<rect x="1.5" y="1.5" width="197" height="277" rx="12" fill="#fdfdfb" stroke="#8a8a8a" stroke-width="3"/>` +
    cornerIndex(rank, suit) +
    extra +
    suitShape(suit, 50, 158, 100) +
    `</svg>`
  );
}

export const CARD_BACK_SVG =
  `<svg ${XMLNS} viewBox="0 0 ${ART_W} ${ART_H}" role="img" aria-label="card back">` +
  `<defs><pattern id="lattice" width="20" height="20" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">` +
  `<rect width="20" height="20" fill="#7a1420"/><rect width="10" height="10" fill="#9c2230"/>` +
  `<rect x="10" y="10" width="10" height="10" fill="#9c2230"/></pattern></defs>` +
  `<rect x="1.5" y="1.5" width="197" height="277" rx="12" fill="#fdfdfb" stroke="#8a8a8a" stroke-width="3"/>` +
  `<rect x="13" y="13" width="174" height="254" rx="7" fill="url(#lattice)"/>` +
  `</svg>`;

// One suit mark on its own, in black, for building reference shapes.
export function suitSvg(suit, size = 200) {
  return (
    `<svg ${XMLNS} width="${size}" height="${size}" viewBox="0 0 100 100">` +
    `<rect width="100" height="100" fill="#fff"/><g fill="#000">${SUIT_SHAPES[suit]}</g></svg>`
  );
}
