// Jacks or Better camera helper: startup options screen + live camera screen.
import { RANKS, HAND_NAMES, handCategory } from "../src/engine.js";
import { createAdvisor, fullReturn } from "../src/fast.js";
import { createVision } from "../src/vision.js";
import { createAdviceTracker } from "./advice.js";
import { createPhaseReader } from "../src/phase.js";

const $ = (id) => document.getElementById(id);
const DEMO = new URLSearchParams(location.search).has("demo"); // fake camera, for testing without one
const DEMO_STILL = new URLSearchParams(location.search).has("still"); // demo keeps one hand on screen (for example pictures)
const DEMO_FINISHED = new URLSearchParams(location.search).has("finished"); // demo shows a finished hand (DEAL, GAME OVER)

// ---------- settings ----------

const HANDS = [
  // [settings key, label, engine category]
  ["sf", "Straight flush", 8],
  ["quads", "Four of a kind", 7],
  ["fullHouse", "Full house", 6],
  ["flush", "Flush", 5],
  ["straight", "Straight", 4],
  ["trips", "Three of a kind", 3],
  ["twoPair", "Two pair", 2],
  ["jacks", "Jacks or better", 1],
];
const PRESETS = [[9, 6], [9, 5], [8, 6], [8, 5], [7, 5], [6, 5]];
const DEFAULTS = {
  pays: { royalMax: 4000, sf: 50, quads: 25, fullHouse: 9, flush: 6, straight: 4, trips: 3, twoPair: 2, jacks: 1 },
  showNumbers: true,
  speak: false,
  steady: true,
  hideAfterDraw: true,
  collapsed: false, // camera view hidden, only the answer panel showing
  sideways: false, // hold the app sideways even when the phone's auto-rotate is off
};
const STORAGE_KEY = "job-helper-settings-v1";

function loadSettings() {
  const settings = JSON.parse(JSON.stringify(DEFAULTS)); // (structuredClone is missing on older phones)
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    if (saved && typeof saved === "object") {
      for (const key of Object.keys(DEFAULTS.pays)) {
        const value = saved.pays?.[key];
        if (Number.isInteger(value) && value >= 0 && value <= 1_000_000) settings.pays[key] = value;
      }
      for (const key of ["showNumbers", "speak", "steady", "hideAfterDraw", "collapsed", "sideways"]) {
        if (typeof saved[key] === "boolean") settings[key] = saved[key];
      }
    }
  } catch {
    // Unreadable saved settings: fall back to the defaults.
  }
  return settings;
}

function saveSettings() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Private browsing can refuse storage; the app still works for this visit.
  }
}

const settings = loadSettings();

// The owner always bets the maximum, five coins, so the bet is fixed and the
// royal flush always pays its five-coin total.
const COINS = 5;

// Payouts for the whole five-coin bet (not per coin), indexed by engine hand
// category. Working in whole coins keeps every figure an exact integer.
function payArray(from = settings) {
  const { pays } = from;
  const pay = new Array(10).fill(0);
  for (const [key, , category] of HANDS) pay[category] = pays[key] * COINS;
  pay[9] = pays.royalMax;
  return pay;
}

// ---------- startup screen ----------

function buildSetup() {
  const body = $("pays").tBodies[0];
  for (const [key, label] of HANDS) {
    const row = body.insertRow();
    row.insertCell().textContent = label;
    const input = document.createElement("input");
    input.type = "number";
    input.inputMode = "numeric";
    input.min = "0";
    input.step = "1";
    input.id = `pay-${key}`;
    input.setAttribute("aria-label", `${label}, pays for one coin`);
    input.addEventListener("input", readPayInputs);
    row.insertCell().appendChild(input);
  }
  $("royal-max").addEventListener("input", readPayInputs);

  for (const [fullHouse, flush] of PRESETS) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = `${fullHouse}/${flush}`;
    button.dataset.fullHouse = fullHouse;
    button.dataset.flush = flush;
    button.addEventListener("click", () => {
      settings.pays = { ...DEFAULTS.pays, fullHouse, flush };
      settingsChanged();
    });
    $("presets").appendChild(button);
  }

  for (const [id, key] of [["opt-numbers", "showNumbers"], ["opt-speak", "speak"], ["opt-steady", "steady"], ["opt-finished", "hideAfterDraw"]]) {
    $(id).addEventListener("change", () => {
      settings[key] = $(id).checked;
      saveSettings();
    });
  }

  $("return-button").addEventListener("click", showReturn);
  $("start").addEventListener("click", start);
  $("back").addEventListener("click", stop);
  $("advice").addEventListener("click", treatAsDeal);
  $("turn").hidden = !CAN_TURN;
  $("turn").addEventListener("click", turn);
  $("collapse").addEventListener("click", () => {
    settings.collapsed = !settings.collapsed;
    saveSettings();
    showCollapsed();
  });
  showCollapsed();
  showSettings();
}

function readPayInputs() {
  let valid = true;
  const read = (input, key) => {
    const value = Number(input.value);
    if (input.value.trim() === "" || !Number.isInteger(value) || value < 0 || value > 1_000_000) {
      valid = false;
      input.setAttribute("aria-invalid", "true");
    } else {
      input.removeAttribute("aria-invalid");
      settings.pays[key] = value;
    }
  };
  for (const [key] of HANDS) read($(`pay-${key}`), key);
  read($("royal-max"), "royalMax");
  $("start").disabled = !valid;
  $("return-button").disabled = !valid;
  showError(valid ? "" : "Each payout must be a whole number, 0 or more.");
  if (valid) {
    saveSettings();
    markPreset();
    $("return-out").textContent = "";
  }
}

function markPreset() {
  const { pays } = settings;
  const standard = Object.keys(DEFAULTS.pays).every(
    (key) => key === "fullHouse" || key === "flush" || pays[key] === DEFAULTS.pays[key]
  );
  for (const button of $("presets").children) {
    const match = standard && Number(button.dataset.fullHouse) === pays.fullHouse && Number(button.dataset.flush) === pays.flush;
    button.setAttribute("aria-pressed", String(match));
  }
}

function showSettings() {
  for (const [key] of HANDS) $(`pay-${key}`).value = settings.pays[key];
  $("royal-max").value = settings.pays.royalMax;
  markPreset();
  $("opt-numbers").checked = settings.showNumbers;
  $("opt-speak").checked = settings.speak;
  $("opt-steady").checked = settings.steady;
  $("opt-finished").checked = settings.hideAfterDraw;
}

function settingsChanged() {
  saveSettings();
  showSettings();
  $("return-out").textContent = "";
  $("start").disabled = false;
  $("return-button").disabled = false;
  showError("");
}

// Collapsed: the camera view is hidden and only the answer panel shows. The
// camera keeps running and the answer keeps updating; the status line still
// says whether the cards are in view.
function showCollapsed() {
  $("run").classList.toggle("collapsed", settings.collapsed);
  $("collapse").textContent = settings.collapsed ? "Show camera" : "Hide camera";
  $("collapse").setAttribute("aria-pressed", String(settings.collapsed));
}

// ---------- turning the screen ----------
// A phone turns the page by itself when its "Auto rotate" switch is on. The
// Turn button is for when that switch is off: it asks the phone to hold the
// app sideways. Phones allow that for an installed app, and otherwise only for
// a page shown full screen, so full screen is the second thing tried.
const CAN_TURN =
  Boolean(screen.orientation && screen.orientation.lock) &&
  (matchMedia("(pointer: coarse)").matches || new URLSearchParams(location.search).has("turn"));
let turned = false; // the app is being held sideways right now
let wentFullScreen = false; // ...and had to go full screen to be allowed to
let noticeUntil = 0; // a message in the status line stays until this time

// A browser that neither agrees nor refuses must not leave the button hanging.
const within = (promise, ms) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error("no answer")), ms))]);

async function holdSideways() {
  try {
    await within(screen.orientation.lock("landscape"), 2000);
    return true;
  } catch {
    // Not allowed as an ordinary page: try again full screen.
  }
  try {
    if (!document.fullscreenElement) {
      await within(document.documentElement.requestFullscreen(), 2000);
      wentFullScreen = true;
    }
    await within(screen.orientation.lock("landscape"), 2000);
    return true;
  } catch {
    wentFullScreen = wentFullScreen || Boolean(document.fullscreenElement);
    letGoOfScreen();
    return false;
  }
}

// Back to following the phone.
function letGoOfScreen() {
  try {
    screen.orientation.unlock();
  } catch {
    // Nothing was being held.
  }
  if (wentFullScreen && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  wentFullScreen = false;
  turned = false;
  showTurned();
}

function showTurned() {
  $("turn").setAttribute("aria-pressed", String(turned));
  $("turn").textContent = turned ? "Turn back" : "Turn";
}

async function turn() {
  if (turned) {
    settings.sideways = false;
    saveSettings();
    letGoOfScreen();
    return;
  }
  turned = await holdSideways();
  showTurned();
  if (turned) {
    settings.sideways = true;
    saveSettings();
  } else {
    $("status").textContent = "Could not turn. Switch on the phone's Auto rotate, then turn the phone.";
    noticeUntil = performance.now() + 6000;
  }
}

// Leaving full screen (the back gesture) also lets go of the screen.
document.addEventListener("fullscreenchange", () => {
  if (!document.fullscreenElement && wentFullScreen) {
    wentFullScreen = false;
    turned = false;
    showTurned();
  }
});

function showError(text) {
  $("setup-error").textContent = text;
  $("setup-error").hidden = !text;
}

function showReturn() {
  $("return-out").textContent = "Working it out…";
  setTimeout(() => {
    const value = fullReturn(payArray()) / COINS;
    $("return-out").textContent =
      `With perfect play this machine pays back ${(value * 100).toFixed(4)}% of the money bet over the long run.`;
  }, 30);
}

// ---------- camera screen ----------

const SUIT_MARKS = ["\u2663\uFE0E", "\u2666\uFE0E", "\u2665\uFE0E", "\u2660\uFE0E"];
const IDLE_MESSAGE = "Point the camera at the five cards";

// Everything belonging to one visit to the camera screen. A fresh object is
// made on every Start, and every callback carries the one it was started
// with, so a callback left over from an earlier visit cannot touch a new one.
let run = null;

// The card reader and the strategy tables are slow to build, so they are kept
// between visits and only rebuilt when the pay table changes.
let cachedReader = null;
let cachedPhaseReader; // undefined = not loaded yet, null = unavailable
const PHASE_EVERY_MS = 900; // the screen labels are read at most this often (it is slow work)
let cachedAdvisor = { key: "", advisor: null };

function buildTiles() {
  const tiles = $("tiles");
  tiles.textContent = "";
  for (let i = 0; i < 5; i++) {
    const tile = document.createElement("div");
    tile.className = "tile empty";
    tile.innerHTML = '<div class="card">?</div><div class="verdict">&nbsp;</div>';
    tiles.appendChild(tile);
  }
}

function cardLabel(card) {
  const rank = RANKS[card >> 2] === "T" ? "10" : RANKS[card >> 2];
  const suit = card & 3;
  const red = suit === 1 || suit === 2;
  return `${rank}<span class="${red ? "red" : ""}">${SUIT_MARKS[suit]}</span>`;
}

const sameCards = (p, q) => Boolean(p && q) && p.every((card, i) => card === q[i]);

// The three things the panel can show. Each replaces the headline, the tiles,
// the detail line and any speech together, so they can never disagree.
function showNothing(current) {
  current.hold = null;
  $("advice").className = "";
  $("headline").textContent = IDLE_MESSAGE;
  $("detail").textContent = "";
  for (const tile of $("tiles").children) {
    tile.className = "tile empty";
    tile.firstChild.textContent = "?";
    tile.lastChild.innerHTML = "&nbsp;";
  }
  if ("speechSynthesis" in window) speechSynthesis.cancel();
}

function showAdvice(current, hand) {
  const best = current.advisor.best(hand);
  current.hold = best.hold;
  const count = best.held.length;
  $("advice").className = "";
  $("headline").textContent =
    count === 5 ? "KEEP ALL FIVE" : count === 0 ? "THROW ALL FIVE AWAY" : `HOLD ${count} CARD${count === 1 ? "" : "S"}`;
  [...$("tiles").children].forEach((tile, i) => {
    tile.className = best.hold[i] ? "tile hold" : "tile";
    tile.firstChild.innerHTML = cardLabel(hand[i]);
    tile.lastChild.textContent = best.hold[i] ? "HOLD" : "throw";
  });
  const dealt = HAND_NAMES[handCategory(...hand)];
  const { showNumbers, speak } = current.settings;
  $("detail").textContent = showNumbers
    ? `You have: ${dealt}. Best play is worth ${(best.ev / COINS).toFixed(4)} coins per coin bet on average.`
    : `You have: ${dealt}.`;
  if (speak && "speechSynthesis" in window) {
    const positions = best.hold.map((keep, i) => (keep ? i + 1 : 0)).filter(Boolean);
    const words = count === 5 ? "Keep all five" : count === 0 ? "Throw all five away" : `Hold ${positions.join(", ")}`;
    speechSynthesis.cancel();
    speechSynthesis.speak(new SpeechSynthesisUtterance(words));
  }
}

function showFinished(current, hand) {
  current.hold = null;
  $("advice").className = "finished";
  $("headline").textContent = "HAND OVER";
  [...$("tiles").children].forEach((tile, i) => {
    tile.className = "tile";
    tile.firstChild.innerHTML = cardLabel(hand[i]);
    tile.lastChild.innerHTML = "&nbsp;";
  });
  $("detail").textContent = `Result: ${HAND_NAMES[handCategory(...hand)]}. Waiting for the next deal. Tap here if this is a new deal.`;
  if ("speechSynthesis" in window) speechSynthesis.cancel();
}

function render(current, state) {
  if (state.status === "advise") showAdvice(current, state.hand);
  else if (state.status === "finished") showFinished(current, state.hand);
  else showNothing(current);
}

function drawOverlay(current, result, state) {
  if (!result.quads) return;
  const { ctx } = current;
  const matches = state.status !== "none" && sameCards(result.hand, state.hand);
  const unit = ctx.canvas.width / 320;
  ctx.lineJoin = "round";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `800 ${Math.round(9 * unit)}px system-ui, Arial, sans-serif`;
  result.quads.forEach((quad, i) => {
    const keep = matches && state.status === "advise" && current.hold ? current.hold[i] : null;
    ctx.beginPath();
    ctx.moveTo(quad[0].x, quad[0].y);
    for (let k = 1; k < 4; k++) ctx.lineTo(quad[k].x, quad[k].y);
    ctx.closePath();
    ctx.lineWidth = (keep ? 2.2 : 1) * unit;
    ctx.strokeStyle = keep === null ? (matches ? "#8a96a1" : "#ffb648") : keep ? "#2fd36b" : "#8a96a1";
    ctx.stroke();
    if (keep === false) {
      ctx.fillStyle = "rgba(10, 14, 18, 0.55)";
      ctx.fill();
    }
    if (keep) {
      const cx = (quad[0].x + quad[1].x + quad[2].x + quad[3].x) / 4;
      const cy = (quad[0].y + quad[1].y + quad[2].y + quad[3].y) / 4;
      const width = ctx.measureText("HOLD").width + 6 * unit;
      ctx.fillStyle = "#2fd36b";
      ctx.fillRect(cx - width / 2, cy - 7 * unit, width, 14 * unit);
      ctx.fillStyle = "#04210f";
      ctx.fillText("HOLD", cx, cy);
    }
  });
}

// One camera picture, already drawn on the canvas. `startedAt` is when work on
// this picture began, so the speed shown covers copying it off the camera too.
function handleFrame(current, image, frameId, startedAt) {
  const result = current.process(image);
  const now = performance.now();
  // What the screen labels say (DRAW, DEAL, GAME OVER...). Read when the cards
  // change and every so often after that, not on every picture.
  let phase;
  if (current.readPhase && result.quads) {
    const key = result.hand ? result.hand.join(",") : "";
    if (now - current.phaseAt > PHASE_EVERY_MS || (key && key !== current.phaseKey)) {
      current.phase = current.readPhase(image, result.quads).phase;
      current.phaseAt = now;
      current.phaseKey = key;
    }
    phase = current.phase;
  }
  const state = current.tracker.frame({ hand: result.hand, time: now, frameId, phase });
  if (state.changed) render(current, state);

  let status;
  if (state.status === "advise") status = "Reading five cards";
  else if (state.status === "finished") status = "Hand finished";
  else if (result.hand) status = "Checking…";
  else if (!result.quads) status = "Looking for five cards…";
  else if (result.readings.some((reading) => reading.reason === "card too small in the picture")) {
    status = "Move closer: the cards are too small to read";
  } else status = "Cards found, not clear enough to read";
  if (now >= noticeUntil) $("status").textContent = status;
  drawOverlay(current, result, state);

  current.times.push(performance.now() - startedAt);
  current.frames++;
  if (now - current.lastSpeedAt > 1000) {
    const mean = current.times.reduce((sum, value) => sum + value, 0) / current.times.length;
    const seconds = (now - current.lastSpeedAt) / 1000;
    $("speed").textContent = `${mean.toFixed(1)} ms per picture, ${Math.round(current.frames / seconds)} per second`;
    current.times.length = 0;
    current.frames = 0;
    current.lastSpeedAt = now;
  }
}

function cameraLoop(current, metadata) {
  if (!current.active) return;
  const video = $("video");
  const canvas = $("view");
  // Which picture this is. Without it, a slow camera would let the same
  // picture be counted twice as if it were a second opinion.
  const frameId = metadata ? (metadata.presentedFrames ?? metadata.mediaTime) : video.currentTime;
  if (video.readyState >= 2 && video.videoWidth > 0 && frameId !== current.lastFrameId) {
    current.lastFrameId = frameId;
    const startedAt = performance.now();
    if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
    }
    current.ctx.drawImage(video, 0, 0);
    handleFrame(current, current.ctx.getImageData(0, 0, canvas.width, canvas.height), frameId, startedAt);
  }
  if (video.requestVideoFrameCallback) video.requestVideoFrameCallback((_now, next) => cameraLoop(current, next));
  else requestAnimationFrame(() => cameraLoop(current, null));
}

function demoLoop(current) {
  if (!current.active) return;
  const startedAt = performance.now();
  const image = current.demoFrame(startedAt);
  const canvas = $("view");
  if (canvas.width !== image.width || canvas.height !== image.height) {
    canvas.width = image.width;
    canvas.height = image.height;
  }
  current.ctx.putImageData(image, 0, 0);
  handleFrame(current, image, ++current.demoCount, startedAt);
  requestAnimationFrame(() => demoLoop(current));
}

async function makeDemoSource() {
  const { loadCardImages, createSynth, makeRandom } = await import("./synth.js");
  const render = createSynth(await loadCardImages(), 1280, 720, 7);
  const random = makeRandom(31);
  let hand = null;
  let options = null;
  let changeAt = 0;
  return (now) => {
    if (now >= changeAt && !(DEMO_STILL && hand)) {
      const picked = new Set();
      while (picked.size < 5) picked.add(Math.floor(random() * 52));
      hand = [...picked];
      options = { scale: 0.8, rotate: random() * 4 - 2, jitter: 0.012, blur: 0.8, gain: 0.9, noise: 4, finished: DEMO_FINISHED };
      changeAt = now + 3000;
    }
    // For the first moment of each hand show card backs, as a real deal does.
    return render(!DEMO_STILL && changeAt - now > 2700 ? [null, null, null, null, null] : hand, options);
  };
}

async function keepAwake(current) {
  try {
    const lock = await navigator.wakeLock?.request("screen");
    if (!lock) return;
    if (!current.active) {
      lock.release().catch(() => {}); // the visit ended while the phone was deciding
      return;
    }
    current.wakeLock = lock;
    lock.addEventListener("release", () => {
      if (current.wakeLock === lock) current.wakeLock = null;
    });
  } catch {
    // Not supported or refused: the phone may dim, nothing else breaks.
  }
}

async function start() {
  if (run || $("setup").inert) return;
  showError("");
  // One fixed copy of the options for the whole visit, and the options screen
  // is frozen while the camera starts, so the strategy, the coins shown and
  // the other choices can never come from two different moments.
  const chosen = JSON.parse(JSON.stringify(settings));
  const pay = payArray(chosen);
  $("setup").inert = true;
  $("start").textContent = "Getting ready…";
  const current = {
    active: false, settings: chosen, process: null, advisor: null, tracker: null, ctx: null,
    stream: null, wakeLock: null, timer: null, hold: null, demoFrame: null, demoCount: 0,
    readPhase: null, phase: "unknown", phaseAt: -Infinity, phaseKey: "",
    lastFrameId: null, times: [], frames: 0, lastSpeedAt: 0,
  };
  try {
    if (!DEMO && !navigator.mediaDevices?.getUserMedia) {
      throw new Error(
        window.isSecureContext
          ? "This browser cannot use the camera."
          : "The camera only works on a secure page. Open the app from its https address."
      );
    }
    if (!cachedReader) {
      const templates = await (await fetch("templates.json", { cache: "no-store" })).json();
      cachedReader = createVision(templates);
    }
    current.process = cachedReader;
    if (cachedPhaseReader === undefined) {
      // Optional: without the word shapes the app still works, it just cannot
      // read the screen labels.
      try {
        cachedPhaseReader = createPhaseReader(await (await fetch("words.json", { cache: "no-store" })).json());
      } catch {
        cachedPhaseReader = null;
      }
    }
    current.readPhase = cachedPhaseReader;
    await new Promise((resolve) => setTimeout(resolve, 30)); // let "Getting ready" paint
    const key = pay.join(",");
    if (cachedAdvisor.key !== key) cachedAdvisor = { key, advisor: createAdvisor(pay) };
    current.advisor = cachedAdvisor.advisor;
    current.tracker = createAdviceTracker({
      confirmFrames: chosen.steady ? 2 : 1,
      hideAfterDraw: chosen.hideAfterDraw,
      keepsAll: (hand) => current.advisor.best(hand).held.length === 5,
    });
    current.ctx = $("view").getContext("2d", { willReadFrequently: true });

    if (DEMO) {
      current.demoFrame = await makeDemoSource();
    } else {
      try {
        current.stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
        });
      } catch (error) {
        const denied = error && (error.name === "NotAllowedError" || error.name === "SecurityError");
        throw new Error(
          denied
            ? "The camera was blocked. Allow camera access for this page in the browser, then press Start again."
            : error && error.name === "NotFoundError"
              ? "No camera was found on this device."
              : `The camera could not be started (${(error && error.message) || error}).`
        );
      }
    }

    // Show the camera screen before asking the video to play: some phones
    // will not play a video that is inside a hidden part of the page.
    $("setup").hidden = true;
    $("run").hidden = false;
    buildTiles();
    showNothing(current);
    $("status").textContent = "Starting the camera…";
    $("speed").textContent = "";
    if (!DEMO) {
      $("video").srcObject = current.stream;
      await $("video").play();
    }

    current.active = true;
    current.lastSpeedAt = performance.now();
    run = current;
    // Advice must expire even if the camera stops sending pictures.
    current.timer = setInterval(() => {
      if (!current.active) return;
      const state = current.tracker.tick(performance.now());
      if (state.changed) {
        render(current, state);
        // The status line must not go on describing cards that were just cleared.
        if (performance.now() >= noticeUntil) $("status").textContent = "Looking for five cards…";
      }
    }, 150);
    keepAwake(current);
    // Sideways last time: ask again, quietly. If the phone refuses, the Turn button is still there.
    if (CAN_TURN && chosen.sideways) holdSideways().then((ok) => { turned = ok && current.active; showTurned(); if (ok && !current.active) letGoOfScreen(); });
    if (DEMO) demoLoop(current);
    else cameraLoop(current, null);
  } catch (error) {
    endVisit(current);
    showError((error && error.message) || String(error));
  } finally {
    $("setup").inert = false;
    $("start").textContent = "Start camera";
  }
}

function endVisit(current) {
  current.active = false;
  if (current.timer) clearInterval(current.timer);
  if (current.stream) for (const track of current.stream.getTracks()) track.stop();
  current.stream = null;
  current.wakeLock?.release?.().catch(() => {});
  current.wakeLock = null;
  if (run === current) run = null;
  if (turned) letGoOfScreen();
  $("video").srcObject = null;
  if ("speechSynthesis" in window) speechSynthesis.cancel();
  $("run").hidden = true;
  $("setup").hidden = false;
}

function stop() {
  if (run) endVisit(run);
}

// The user overrules "hand over": treat the cards on screen as a new deal.
function treatAsDeal() {
  if (!run) return;
  const state = run.tracker.treatAsDeal(performance.now());
  if (state.changed) render(run, state);
}

// A phone pauses the camera and drops the keep-awake request when the page is
// hidden. On return, forget what was on screen and ask to stay awake again.
document.addEventListener("visibilitychange", () => {
  if (!run) return;
  if (document.visibilityState === "visible") {
    keepAwake(run);
  } else {
    render(run, run.tracker.reset());
  }
});

// ---------- keeping a copy on the device ----------

// Registers the service worker (app/sw.js), which stores the app on the device
// so it opens with no computer and no internet, then says plainly whether that
// worked. Browsers refuse this on a page whose security certificate they do not
// trust, even though they still allow the camera there.
async function keepOnDevice() {
  const out = $("offline-status");
  const needsLink = "Not saved on this device: it has to be opened from its link each time.";
  if (!("serviceWorker" in navigator) || !window.isSecureContext) {
    out.textContent = needsLink;
    return;
  }
  try {
    const registered = await navigator.serviceWorker.register("sw.js");
    // A first visit, or a new version: the files are being downloaded and
    // saved now. That can take a while on a slow connection, so wait for the
    // browser to say it finished or failed instead of guessing from a clock.
    const saving = registered.installing;
    if (saving) {
      if (!registered.active) out.textContent = "Saving a copy on this device… keep this page open for a moment.";
      try {
        await new Promise((resolve, reject) => {
          const check = () => {
            if (saving.state === "installed" || saving.state === "activating" || saving.state === "activated") resolve();
            else if (saving.state === "redundant") reject(new Error("download failed"));
          };
          saving.addEventListener("statechange", check);
          check();
        });
      } catch {
        if (!registered.active) {
          out.textContent = "Could not save a copy on this device: a file did not finish downloading. Check the connection and reload this page.";
          return;
        }
      }
    }
    const registration = await navigator.serviceWorker.ready;
    navigator.serviceWorker.addEventListener("message", (event) => {
      if (!event.data || typeof event.data.saved !== "boolean") return;
      out.textContent = event.data.saved
        ? "Saved on this device. It now opens with no computer and no internet. " +
          "For a home-screen icon, use the browser menu and choose Add to Home Screen. " +
          `(Version ${event.data.version}.)`
        : needsLink;
    });
    registration.active.postMessage("saved?");
  } catch {
    out.textContent =
      "Could not save a copy on this device (the browser did not trust this page enough). " +
      "It has to be opened from its link each time.";
  }
}

buildSetup();
keepOnDevice();
