import assert from "node:assert/strict";
import test from "node:test";
import { claimPinches } from "./pinch-guard.ts";

const inside = {};
const outside = {};
const area = { contains: (node) => node === inside };

function claimed(type, props, { getArea = () => area, abort = false } = {}) {
  const win = new EventTarget();
  const controller = new AbortController();
  claimPinches(win, getArea, controller.signal);
  if (abort) controller.abort();
  const event = new Event(type, { cancelable: true });
  for (const [key, value] of Object.entries(props)) {
    Object.defineProperty(event, key, { value });
  }
  win.dispatchEvent(event);
  return event.defaultPrevented;
}
const touches = (...targets) => ({ touches: targets.map((target) => ({ target })) });

test("claims two-finger touches with any finger on the page", () => {
  assert.equal(claimed("touchstart", touches(inside, inside)), true);
  assert.equal(claimed("touchmove", touches(inside, outside)), true);
});

test("leaves single touches and pinches elsewhere alone", () => {
  assert.equal(claimed("touchstart", touches(inside)), false);
  assert.equal(claimed("touchstart", touches(outside, outside)), false);
});

test("stops claiming without a page or after unmount", () => {
  assert.equal(claimed("touchstart", touches(inside, inside), { getArea: () => null }), false);
  assert.equal(claimed("touchstart", touches(inside, inside), { abort: true }), false);
});
