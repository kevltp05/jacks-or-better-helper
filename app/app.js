// Jacks or Better camera helper: startup options screen + live camera screen.
import { RANKS, HAND_NAMES, handCategory } from "../src/engine.js";
import { createAdvisor, fullReturn } from "../src/fast.js";
import { createVision } from "../src/vision.js";

const $ = (id) => document.getElementById(id);
const DEMO = new URLSearchParams(location.search).has("demo"); // fake camera, for testing without one

// ---------- settings ----------

const HANDS = [
  // [settings key, label, engine category]
  ["royal", "Royal flush (fewer than 5 coins)", 9],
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
  pays: { royal: 250, royalMax: 4000, sf: 50, quads: 25, fullHouse: 9, flush: 6, straight: 4, trips: 3, twoPair: 2, jacks: 1 },
  coins: 5,
  showNumbers: true,
  speak: false,
  steady: true,
};
const STORAGE_KEY = "job-helper-settings-v1";

function loadSettings() {
  const settings = structuredClone(DEFAULTS);
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    if (saved && typeof saved === "object") {
      for (const key of Object.keys(DEFAULTS.pays)) {
        const value = saved.pays?.[key];
        if (Number.isInteger(value) && value >= 0 && value <= 1_000_000) settings.pays[key] = value;
      }
      if ([1, 2, 3, 4, 5].includes(saved.coins)) settings.coins = saved.coins;
      for (const key of ["showNumbers", "speak", "steady"]) {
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

// Payouts for the whole bet (not per coin), indexed by engine hand category.
// Working in whole coins keeps every figure an exact integer.
function payArray() {
  const { pays, coins } = settings;
  const pay = new Array(10).fill(0);
  for (const [key, , category] of HANDS) pay[category] = pays[key] * coins;
  if (coins === 5) pay[9] = pays.royalMax;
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

  for (let coins = 1; coins <= 5; coins++) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = String(coins);
    button.addEventListener("click", () => {
      settings.coins = coins;
      settingsChanged();
    });
    $("coins").appendChild(button);
  }

  for (const [id, key] of [["opt-numbers", "showNumbers"], ["opt-speak", "speak"], ["opt-steady", "steady"]]) {
    $(id).addEventListener("change", () => {
      settings[key] = $(id).checked;
      saveSettings();
    });
  }

  $("return-button").addEventListener("click", showReturn);
  $("start").addEventListener("click", start);
  $("back").addEventListener("click", stop);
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
  [...$("coins").children].forEach((button, i) => button.setAttribute("aria-pressed", String(i + 1 === settings.coins)));
  $("coins-hint").textContent =
    settings.coins === 5
      ? "Five coins is the usual choice: it unlocks the big royal flush payout."
      : "With fewer than five coins the royal flush pays much less, and the best play can change.";
  $("opt-numbers").checked = settings.showNumbers;
  $("opt-speak").checked = settings.speak;
  $("opt-steady").checked = settings.steady;
}

function settingsChanged() {
  saveSettings();
  showSettings();
  $("return-out").textContent = "";
  $("start").disabled = false;
  $("return-button").disabled = false;
  showError("");
}

function showError(text) {
  $("setup-error").textContent = text;
  $("setup-error").hidden = !text;
}

function showReturn() {
  $("return-out").textContent = "Working it out…";
  setTimeout(() => {
    const value = fullReturn(payArray()) / settings.coins;
    $("return-out").textContent =
      `With perfect play this machine pays back ${(value * 100).toFixed(4)}% of the money bet over the long run.`;
  }, 30);
}

// ---------- camera screen ----------

const SUIT_MARKS = ["♣︎", "♦︎", "♥︎", "♠︎"];
const CLEAR_AFTER_MS = 700; // forget the advice this long after the cards vanish

const run = {
  active: false,
  stream: null,
  process: null,
  advisor: null,
  ctx: null,
  demoFrame: null,
  wakeLock: null,
  pendingKey: "",
  pendingCount: 0,
  shownKey: "",
  shownHold: null,
  lastSeenAt: 0,
  times: [],
  lastSpeedAt: 0,
  frames: 0,
};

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

function clearAdvice(message) {
  run.shownKey = "";
  run.shownHold = null;
  $("headline").textContent = message;
  $("detail").textContent = "";
  for (const tile of $("tiles").children) {
    tile.className = "tile empty";
    tile.firstChild.textContent = "?";
    tile.lastChild.innerHTML = "&nbsp;";
  }
}

function showAdvice(hand) {
  const best = run.advisor.best(hand);
  run.shownKey = hand.join(",");
  run.shownHold = best.hold;
  const count = best.held.length;
  $("headline").textContent =
    count === 5 ? "KEEP ALL FIVE" : count === 0 ? "THROW ALL FIVE AWAY" : `HOLD ${count} CARD${count === 1 ? "" : "S"}`;
  [...$("tiles").children].forEach((tile, i) => {
    tile.className = best.hold[i] ? "tile hold" : "tile";
    tile.firstChild.innerHTML = cardLabel(hand[i]);
    tile.lastChild.textContent = best.hold[i] ? "HOLD" : "throw";
  });
  const dealt = HAND_NAMES[handCategory(...hand)];
  $("detail").textContent = settings.showNumbers
    ? `You have: ${dealt}. Best play is worth ${(best.ev / settings.coins).toFixed(4)} coins per coin bet on average.`
    : `You have: ${dealt}.`;
  if (settings.speak && "speechSynthesis" in window) {
    const positions = best.hold.map((keep, i) => (keep ? i + 1 : 0)).filter(Boolean);
    const words =
      count === 5 ? "Keep all five" : count === 0 ? "Throw all five away" : `Hold ${positions.join(", ")}`;
    speechSynthesis.cancel();
    speechSynthesis.speak(new SpeechSynthesisUtterance(words));
  }
}

function drawOverlay(result, confirmed) {
  if (!result.quads) return;
  const { ctx } = run;
  const unit = ctx.canvas.width / 320;
  ctx.lineJoin = "round";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `800 ${Math.round(9 * unit)}px system-ui, Arial, sans-serif`;
  result.quads.forEach((quad, i) => {
    const keep = confirmed && run.shownHold ? run.shownHold[i] : null;
    ctx.beginPath();
    ctx.moveTo(quad[0].x, quad[0].y);
    for (let k = 1; k < 4; k++) ctx.lineTo(quad[k].x, quad[k].y);
    ctx.closePath();
    ctx.lineWidth = (keep ? 2.2 : 1) * unit;
    ctx.strokeStyle = keep === null ? "#ffb648" : keep ? "#2fd36b" : "#8a96a1";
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

function handleFrame(image, now) {
  const start = performance.now();
  const result = run.process(image);
  const elapsed = performance.now() - start;

  let confirmed = false;
  if (result.hand) {
    const key = result.hand.join(",");
    run.lastSeenAt = now;
    if (key === run.pendingKey) run.pendingCount++;
    else {
      run.pendingKey = key;
      run.pendingCount = 1;
    }
    if (key !== run.shownKey && run.pendingCount >= (settings.steady ? 2 : 1)) showAdvice(result.hand);
    confirmed = key === run.shownKey;
    $("status").textContent = "Reading five cards";
  } else {
    run.pendingKey = "";
    run.pendingCount = 0;
    $("status").textContent = result.quads ? "Cards found, not sharp enough to read yet" : "Looking for five cards…";
    if (run.shownKey && now - run.lastSeenAt > CLEAR_AFTER_MS) clearAdvice("Point the camera at the five cards");
  }
  drawOverlay(result, confirmed);

  run.times.push(elapsed);
  run.frames++;
  if (now - run.lastSpeedAt > 1000) {
    const mean = run.times.reduce((sum, value) => sum + value, 0) / run.times.length;
    const seconds = (now - run.lastSpeedAt) / 1000;
    $("speed").textContent = `${mean.toFixed(1)} ms per picture, ${Math.round(run.frames / seconds)} per second`;
    run.times.length = 0;
    run.frames = 0;
    run.lastSpeedAt = now;
  }
}

function cameraLoop() {
  if (!run.active) return;
  const video = $("video");
  const canvas = $("view");
  if (video.readyState >= 2 && video.videoWidth > 0) {
    if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
    }
    run.ctx.drawImage(video, 0, 0);
    handleFrame(run.ctx.getImageData(0, 0, canvas.width, canvas.height), performance.now());
  }
  if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(cameraLoop);
  else requestAnimationFrame(cameraLoop);
}

function demoLoop() {
  if (!run.active) return;
  const image = run.demoFrame(performance.now());
  const canvas = $("view");
  if (canvas.width !== image.width || canvas.height !== image.height) {
    canvas.width = image.width;
    canvas.height = image.height;
  }
  run.ctx.putImageData(image, 0, 0);
  handleFrame(image, performance.now());
  requestAnimationFrame(demoLoop);
}

async function makeDemoSource() {
  const { loadCardImages, createSynth, makeRandom } = await import("./synth.js");
  const render = createSynth(await loadCardImages(), 1280, 720, 7);
  const random = makeRandom(31);
  let hand = null;
  let options = null;
  let changeAt = 0;
  return (now) => {
    if (now >= changeAt) {
      const picked = new Set();
      while (picked.size < 5) picked.add(Math.floor(random() * 52));
      hand = [...picked];
      options = { scale: 0.8, rotate: random() * 4 - 2, jitter: 0.012, blur: 0.8, gain: 0.9, noise: 4 };
      changeAt = now + 3000;
    }
    // For the first moment of each hand show card backs, as a real deal does.
    return render(changeAt - now > 2700 ? [null, null, null, null, null] : hand, options);
  };
}

async function start() {
  showError("");
  $("start").disabled = true;
  $("start").textContent = "Getting ready…";
  try {
    if (!DEMO && !navigator.mediaDevices?.getUserMedia) {
      throw new Error(
        window.isSecureContext
          ? "This browser cannot use the camera."
          : "The camera only works on a secure page. Open the https link shown by the server on this phone."
      );
    }
    const templates = await (await fetch("templates.json", { cache: "no-store" })).json();
    run.process = createVision(templates);
    await new Promise((resolve) => setTimeout(resolve, 30)); // let "Getting ready" paint
    run.advisor = createAdvisor(payArray());
    run.ctx = $("view").getContext("2d", { willReadFrequently: true });

    if (DEMO) {
      run.demoFrame = await makeDemoSource();
    } else {
      run.stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
      });
      $("video").srcObject = run.stream;
      await $("video").play();
    }

    $("setup").hidden = true;
    $("run").hidden = false;
    buildTiles();
    clearAdvice("Point the camera at the five cards");
    run.active = true;
    run.pendingKey = "";
    run.pendingCount = 0;
    run.lastSpeedAt = performance.now();
    try {
      run.wakeLock = await navigator.wakeLock?.request("screen"); // keep the phone from sleeping
    } catch {
      // Not supported or refused: the phone may dim, nothing else breaks.
    }
    if (DEMO) demoLoop();
    else cameraLoop();
  } catch (error) {
    const denied = error && (error.name === "NotAllowedError" || error.name === "SecurityError");
    showError(
      denied
        ? "The camera was blocked. Allow camera access for this page in the browser, then press Start again."
        : error.name === "NotFoundError"
          ? "No camera was found on this device."
          : error.message || String(error)
    );
    stop();
  } finally {
    $("start").disabled = false;
    $("start").textContent = "Start camera";
  }
}

function stop() {
  run.active = false;
  if (run.stream) {
    for (const track of run.stream.getTracks()) track.stop();
    run.stream = null;
  }
  $("video").srcObject = null;
  run.wakeLock?.release?.().catch(() => {});
  run.wakeLock = null;
  if ("speechSynthesis" in window) speechSynthesis.cancel();
  $("run").hidden = true;
  $("setup").hidden = false;
}

// A phone pauses the camera when the page is hidden; pick up cleanly on return.
document.addEventListener("visibilitychange", async () => {
  if (document.visibilityState === "visible" && run.active) {
    try {
      run.wakeLock = await navigator.wakeLock?.request("screen");
    } catch {
      // ignore
    }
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
    await navigator.serviceWorker.register("sw.js");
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
