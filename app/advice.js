// Decides what the app may show, given a stream of card readings over time.
// Pure logic: no camera, no page. It exists so that these rules can be tested
// with made-up sequences of readings.
//
// The rules, in order of importance:
//  1. Never show advice for cards that are not the ones on screen. The moment a
//     confident reading disagrees with what is shown, the display is cleared;
//     it comes back only when the new cards have been confirmed.
//  2. A reading counts once per camera picture. Seeing the same picture twice
//     is not a second opinion.
//  3. Advice does not linger. If the shown cards stop being re-read (blur, the
//     cards turning over, the camera stalling) it is cleared after a short
//     grace period, whether or not new pictures arrive.
//  4. A hand that is the result of a draw gets no advice. The machine cannot
//     tell us which phase it is in, so this is inferred: if the new hand keeps
//     at least one card of the hand we just advised on, in the same position,
//     the player held it and this is the finished hand. When that cannot be
//     told (the player threw all five away, or kept all five) the app shows
//     advice rather than risk hiding it on a real deal.

const sameCards = (p, q) => p.length === q.length && p.every((card, i) => card === q[i]);

function sharedPositions(p, q) {
  let count = 0;
  for (let i = 0; i < 5; i++) if (p[i] === q[i]) count++;
  return count;
}

export function createAdviceTracker({
  confirmFrames = 2, // matching camera pictures needed before new cards are believed
  graceMs = 400, // how long shown cards may go un-re-read before they are cleared
  hideAfterDraw = true, // rule 4
  forgetMs = 120_000, // after this long, the previous hand no longer explains anything
  keepsAll = () => false, // (hand) => true when the advice for it was "keep all five"
} = {}) {
  let shown = null; // { hand, kind: "deal" | "result" } currently displayed
  let previous = null; // the last confirmed hand, even after it left the display
  let pending = null; // { hand, count } being confirmed
  let lastFrameId = null;
  let lastAgreeAt = 0;

  const view = (changed) => ({
    status: !shown ? "none" : shown.kind === "deal" ? "advise" : "finished",
    hand: shown ? shown.hand : null,
    changed,
  });

  function confirm(hand, time) {
    let kind = "deal";
    if (previous && sameCards(previous.hand, hand)) {
      kind = previous.kind; // the same cards back after a blur: nothing has happened
    } else if (
      hideAfterDraw && previous && previous.kind === "deal" && !previous.keptAll &&
      time - previous.time <= forgetMs && sharedPositions(previous.hand, hand) >= 1
    ) {
      kind = "result";
    }
    previous = { hand, kind, time, keptAll: kind === "deal" ? Boolean(keepsAll(hand)) : false };
    shown = { hand, kind };
    lastAgreeAt = time;
    pending = null;
  }

  return {
    // One camera picture. `hand` is five card numbers, or null when the reader
    // refused. `frameId` identifies the picture; repeats are ignored.
    frame({ hand, time, frameId }) {
      if (frameId !== undefined && frameId !== null) {
        if (frameId === lastFrameId) return view(false);
        lastFrameId = frameId;
      }
      if (!hand) {
        pending = null;
        if (shown && time - lastAgreeAt > graceMs) {
          shown = null;
          return view(true);
        }
        return view(false);
      }
      if (shown && sameCards(shown.hand, hand)) {
        lastAgreeAt = time;
        pending = null;
        return view(false);
      }
      // A confident reading that is not what is on display.
      let changed = false;
      if (shown) {
        shown = null;
        changed = true;
      }
      if (pending && sameCards(pending.hand, hand)) pending.count++;
      else pending = { hand: hand.slice(), count: 1 };
      if (pending.count >= confirmFrames) {
        confirm(pending.hand, time);
        changed = true;
      }
      return view(changed);
    },

    // Called on a timer, so advice still expires if camera pictures stop coming.
    tick(time) {
      if (shown && time - lastAgreeAt > graceMs) {
        shown = null;
        pending = null;
        return view(true);
      }
      return view(false);
    },

    // The user says the hand marked "finished" is really a new deal.
    treatAsDeal(time) {
      if (!shown || shown.kind === "deal") return view(false);
      shown = { hand: shown.hand, kind: "deal" };
      previous = { hand: shown.hand, kind: "deal", time, keptAll: Boolean(keepsAll(shown.hand)) };
      return view(true);
    },

    reset() {
      shown = null;
      previous = null;
      pending = null;
      lastFrameId = null;
      return view(true);
    },
  };
}
