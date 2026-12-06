// Fake camera pictures of the practice screen, for building templates and for
// self-testing the card reader without a real phone. Browser only.
import { cardFaceSvg, CARD_BACK_SVG, ART_W, ART_H } from "../src/card-art.js";
import { squareToQuad } from "../src/vision.js";

const MON_W = 1120; // the pretend monitor, drawn flat, then "photographed"
const MON_H = 630;
const HAND_ROWS = [
  "ROYAL FLUSH", "STRAIGHT FLUSH", "FOUR OF A KIND", "FULL HOUSE", "FLUSH",
  "STRAIGHT", "THREE OF A KIND", "TWO PAIR", "JACKS OR BETTER",
];

async function svgToImage(svg) {
  const sized = svg.replace("<svg ", `<svg width="${ART_W}" height="${ART_H}" `);
  const image = new Image();
  image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(sized);
  await image.decode();
  return image;
}

export async function loadCardImages() {
  const faces = await Promise.all(Array.from({ length: 52 }, (_, card) => svgToImage(cardFaceSvg(card))));
  const back = await svgToImage(CARD_BACK_SVG);
  return { faces, back };
}

// Small repeatable random generator.
export function makeRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Draws the practice screen the way sim/ lays it out: blue screen, yellow pay
// table with a red bet column, hand name, HELD above kept cards, meters, buttons.
function drawMonitor(ctx, images, hand, held, glare, finished) {
  ctx.fillStyle = "#0b1fd1";
  ctx.fillRect(0, 0, MON_W, MON_H);

  // Pay table.
  ctx.fillStyle = "#0a148f";
  ctx.fillRect(22, 10, MON_W - 44, 196);
  ctx.fillStyle = "#e31b12";
  ctx.fillRect(MON_W - 22 - 124, 10, 124, 196);
  ctx.strokeStyle = "#ffe100";
  ctx.lineWidth = 3;
  ctx.strokeRect(22, 10, MON_W - 44, 196);
  ctx.font = "900 19px Arial";
  ctx.textBaseline = "middle";
  HAND_ROWS.forEach((name, row) => {
    const y = 22 + row * 21.5;
    ctx.fillStyle = "#ffe100";
    ctx.textAlign = "left";
    ctx.fillText(name, 34, y);
    ctx.textAlign = "right";
    for (let column = 0; column < 5; column++) {
      ctx.fillText(String((9 - row) * (column + 1)), MON_W - 34 - (4 - column) * 124, y);
    }
  });

  // Hand name banner.
  ctx.font = "900 36px Arial";
  ctx.textAlign = "center";
  ctx.lineWidth = 5;
  ctx.strokeStyle = "#ffe100";
  ctx.strokeText("JACKS OR BETTER", MON_W / 2, 232);
  ctx.fillStyle = "#e31b12";
  ctx.fillText("JACKS OR BETTER", MON_W / 2, 232);

  // Cards.
  const cardW = 152;
  const cardH = (cardW * ART_H) / ART_W;
  const gap = 10;
  const left = (MON_W - (5 * cardW + 4 * gap)) / 2;
  const top = 290;
  for (let i = 0; i < 5; i++) {
    const x = left + i * (cardW + gap);
    if (held[i]) {
      ctx.fillStyle = "#ffffff";
      ctx.font = "900 21px Arial";
      ctx.fillText("HELD", x + cardW / 2, top - 19);
    }
    const card = hand[i];
    ctx.drawImage(card === null || card === undefined ? images.back : images.faces[card], x, top, cardW, cardH);
    if (glare === i) {
      // A reflection washing out the corner where the rank and suit are printed.
      const gx = x + cardW * 0.2;
      const gy = top + cardH * 0.22;
      const shine = ctx.createRadialGradient(gx, gy, 2, gx, gy, cardW * 0.45);
      shine.addColorStop(0, "rgba(255,255,255,1)");
      shine.addColorStop(0.6, "rgba(255,255,255,0.9)");
      shine.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = shine;
      ctx.fillRect(x - cardW * 0.3, top - cardH * 0.2, cardW, cardH * 0.8);
    }
  }

  // Meters and buttons.
  ctx.font = "900 34px Arial";
  ctx.lineWidth = 5;
  ctx.textAlign = "left";
  ctx.strokeText("WIN 5", 56, 532);
  ctx.fillStyle = "#e31b12";
  ctx.fillText("WIN 5", 56, 532);
  ctx.textAlign = "right";
  ctx.strokeText("CREDIT 995", MON_W - 56, 532);
  ctx.fillText("CREDIT 995", MON_W - 56, 532);
  ctx.font = "900 22px Arial";
  ctx.textAlign = "center";
  ctx.fillStyle = "#ffffff";
  ctx.fillText("BET 5", MON_W / 2, 532);
  // Buttons and status line, as the practice game shows them: DRAW while the
  // game waits for holds, DEAL and GAME OVER once the hand is finished.
  ctx.fillStyle = finished ? "#f6d21a" : "#8c8a80";
  ctx.fillRect(300, 562, 166, 40);
  ctx.fillRect(480, 562, 166, 40);
  ctx.fillStyle = "#f6d21a";
  ctx.fillRect(660, 562, 166, 40);
  ctx.font = "900 19px Arial";
  ctx.textAlign = "center";
  ctx.fillStyle = finished ? "#101a6b" : "#3b3b38";
  ctx.fillText("BET ONE", 383, 583);
  ctx.fillText("BET MAX", 563, 583);
  ctx.fillStyle = "#101a6b";
  ctx.fillText(finished ? "DEAL" : "DRAW", 743, 583);
  ctx.font = "700 13px Arial";
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "left";
  ctx.fillText("JACKS OR BETTER", 56, 616);
  ctx.textAlign = "center";
  ctx.fillText(finished ? "GAME OVER" : "HOLD CARDS, THEN DRAW", MON_W / 2, 616);
}

function invert3x3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = c * h - b * i;
  const C = b * f - c * e;
  const det = a * A + d * B + g * C;
  return [
    A / det, B / det, C / det,
    (f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det,
    (d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det,
  ];
}

// render(hand, options) -> ImageData of a width x height "photo".
//   scale   monitor width as a fraction of the photo width
//   rotate  degrees
//   jitter  random corner displacement, fraction of monitor width (camera angle)
//   blur    pixels
//   gain    brightness multiplier
//   noise   random speckle strength (0..255 units)
//   shiftX, shiftY  off-centre, fraction of photo size
//   held    five booleans: draw a HELD label above that card
//   room    brightness of the room around the monitor (0..255)
//   tint    [r, g, b] multipliers: a camera colour cast
//   glare   index of a card whose corner is washed out by a reflection (-1 = none)
//   stray   true = a white card-sized object sits in the room beside the monitor
//   finished  true = the screen shows a finished hand (DEAL, GAME OVER) instead of one waiting for holds
// A null entry in hand draws a card back.
export function createSynth(images, width = 1280, height = 720, seed = 1) {
  const random = makeRandom(seed);
  const monitor = document.createElement("canvas");
  monitor.width = MON_W;
  monitor.height = MON_H;
  const monitorCtx = monitor.getContext("2d", { willReadFrequently: true });
  const frame = document.createElement("canvas");
  frame.width = width;
  frame.height = height;
  const frameCtx = frame.getContext("2d", { willReadFrequently: true });
  const blurred = document.createElement("canvas");
  blurred.width = width;
  blurred.height = height;
  const blurredCtx = blurred.getContext("2d", { willReadFrequently: true });

  return function render(hand, options = {}) {
    const {
      scale = 0.85, rotate = 0, jitter = 0, blur = 0, gain = 1, noise = 0,
      shiftX = 0, shiftY = 0, held = [], room = 42, tint = [1, 1, 1], glare = -1, stray = false, finished = false,
    } = options;

    drawMonitor(monitorCtx, images, hand, held, glare, finished);
    const source = monitorCtx.getImageData(0, 0, MON_W, MON_H).data;

    const mw = scale * width;
    const mh = (mw * MON_H) / MON_W;
    const cx = width / 2 + shiftX * width;
    const cy = height / 2 + shiftY * height;
    const angle = (rotate * Math.PI) / 180;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const quad = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => {
      const x = (sx * mw) / 2;
      const y = (sy * mh) / 2;
      return {
        x: cx + x * cos - y * sin + (random() - 0.5) * 2 * jitter * mw,
        y: cy + x * sin + y * cos + (random() - 0.5) * 2 * jitter * mw,
      };
    });
    const [a, b, c, d, e, f, g, h] = squareToQuad(quad);
    const inv = invert3x3([a, b, c, d, e, f, g, h, 1]);

    const out = frameCtx.createImageData(width, height);
    const data = out.data;
    let p = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++, p += 4) {
        const W = inv[6] * x + inv[7] * y + inv[8];
        const u = (inv[0] * x + inv[1] * y + inv[2]) / W;
        const v = (inv[3] * x + inv[4] * y + inv[5]) / W;
        if (u < 0 || u >= 1 || v < 0 || v >= 1) {
          data[p] = room + 2; data[p + 1] = room - 2; data[p + 2] = room - 4; data[p + 3] = 255; // the room
          continue;
        }
        let sx = u * MON_W - 0.5;
        let sy = v * MON_H - 0.5;
        if (sx < 0) sx = 0; else if (sx > MON_W - 1.001) sx = MON_W - 1.001;
        if (sy < 0) sy = 0; else if (sy > MON_H - 1.001) sy = MON_H - 1.001;
        const x0 = sx | 0;
        const y0 = sy | 0;
        const fx = sx - x0;
        const fy = sy - y0;
        const q = (y0 * MON_W + x0) * 4;
        const q2 = q + MON_W * 4;
        for (let k = 0; k < 3; k++) {
          const topRow = source[q + k] * (1 - fx) + source[q + 4 + k] * fx;
          const bottomRow = source[q2 + k] * (1 - fx) + source[q2 + 4 + k] * fx;
          data[p + k] = (topRow * (1 - fy) + bottomRow * fy) * gain * tint[k];
        }
        data[p + 3] = 255;
      }
    }

    if (stray) {
      // Level with the card row, at the left edge of the photo.
      const sw = Math.round(width * 0.075);
      const sh = Math.round(sw * 1.4);
      const sy0 = Math.max(0, Math.round(cy + 0.127 * mh - sh / 2));
      for (let y = sy0; y < Math.min(height, sy0 + sh); y++) {
        for (let x = 4; x < 4 + sw; x++) {
          const q = (y * width + x) * 4;
          data[q] = data[q + 1] = data[q + 2] = 245;
        }
      }
    }

    let result = out;
    if (blur > 0) {
      frameCtx.putImageData(out, 0, 0);
      blurredCtx.filter = `blur(${blur}px)`;
      blurredCtx.drawImage(frame, 0, 0);
      result = blurredCtx.getImageData(0, 0, width, height);
    }
    if (noise > 0) {
      const pixels = result.data;
      for (let i = 0; i < pixels.length; i += 4) {
        const speckle = (random() + random() + random() - 1.5) * 2 * noise;
        pixels[i] += speckle;
        pixels[i + 1] += speckle;
        pixels[i + 2] += speckle;
      }
    }
    return result;
  };
}
