import assert from "node:assert/strict";
import test from "node:test";
import { controlDrag, StagePointers } from "./stage-pointers.ts";

function contact(pointerId, isPrimary = true, clientX = 0) {
  return { pointerId, isPrimary, clientX, clientY: 10 };
}

for (const first of [1, 2]) {
  test(`pinch ends when finger ${first} lifts or loses capture`, () => {
    const pointers = new StagePointers();
    pointers.down(contact(1));
    pointers.down(contact(2, false, 50));
    pointers.move(contact(2, false, 100));
    assert.equal(pointers.pair[1].x, 100);
    assert.equal(pointers.end(first), "pinch");
    assert.equal(pointers.pair, null);
    const other = 3 - first;
    pointers.down(contact(3, false));
    assert.equal(pointers.move(contact(other)), false);
    assert.equal(pointers.end(other), "ignored");
    assert.equal(pointers.end(3), "single");
    assert.equal(pointers.end(3), "ignored");
  });
}

test("a fresh primary touch recovers when both releases were missed", () => {
  const pointers = new StagePointers();
  pointers.down(contact(1));
  pointers.down(contact(2, false));
  pointers.down(contact(3));
  assert.equal(pointers.pair, null);
  assert.equal(pointers.move(contact(3, true, 50)), true);
  assert.equal(pointers.end(3), "single");
});

test("zoomed horizontal swipes pan either way while taps and vertical swipes stay distinct", () => {
  assert.equal(controlDrag(null, 2, 8, 3), null);
  assert.equal(controlDrag(null, 2, -32, 5), "pan");
  assert.equal(controlDrag(null, 2, 32, 5), "pan");
  assert.equal(controlDrag(null, 2, 5, -32), "scroll");
  assert.equal(controlDrag(null, 1, 32, 5), "scroll");
});

test("a drag keeps its first direction even when reversed or released near its start", () => {
  assert.equal(controlDrag("pan", 2, 1, 70), "pan");
  assert.equal(controlDrag("pan", 2, 0, 0), "pan");
  assert.equal(controlDrag("scroll", 2, 90, 3), "scroll");
});
