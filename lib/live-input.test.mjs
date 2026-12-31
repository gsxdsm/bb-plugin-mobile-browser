import assert from "node:assert/strict";
import test from "node:test";
import { LiveInput, editDelta, removeLast } from "./live-input.ts";

test("replacements and grapheme deletion", () => {
  assert.deepEqual(editDelta("teh", "the"), { backspaces: 2, text: "he" });
  assert.equal(removeLast("a👩🏽‍💻"), "a");
  assert.deepEqual(editDelta("a👩🏽‍💻", "a"), { backspaces: 1, text: "" });
});

test("edits coalesce behind slow input and stay ordered across Enter", async () => {
  const events = [];
  const live = new LiveInput(assert.fail);
  const send = async (edit) => events.push(edit);
  live.change("ab", send);
  await Promise.resolve();
  live.change("abc", send);
  live.change("a", send);
  live.enqueue(async () => events.push("Enter"));
  live.change("new", send);
  await live.enqueue(async () => {});
  assert.deepEqual(events, [
    { backspaces: 0, text: "ab" },
    { backspaces: 1, text: "" },
    "Enter",
    { backspaces: 0, text: "new" },
  ]);
});

test("failed typing cancels queued submit", async () => {
  const events = [];
  const live = new LiveInput((e) => events.push(e.message));
  live.change("a", async () => {
    throw Error("failed");
  });
  await live.enqueue(async () => events.push("Enter"));
  assert.deepEqual(events, ["failed"]);
});

import { buildEditScript } from "../page-scripts.ts";
import vm from "node:vm";

test("a truncated paste cancels queued deletion of pre-existing text", () =>
  checkPaste(2));

test("a length-limited email field with null selection offsets preserves existing text", () =>
  checkPaste(null));

test("email typing before existing text keeps queued keystrokes", () =>
  checkPaste(null, true));

async function checkPaste(offset, prepend = false) {
  class Input {
    value = "ab";
    selectionStart = offset;
    selectionEnd = offset;
    maxLength = prepend ? 4 : 3;
    matches() {
      return true;
    }
  }
  const field = new Input();
  const page = {
    evaluate: (fn, arg) => fn(arg),
    keyboard: {
      type: (text) => {
        const caret = prepend ? field.value.length - 2 : field.value.length;
        field.value = (
          field.value.slice(0, caret) +
          text +
          field.value.slice(caret)
        ).slice(0, field.maxLength);
      },
      press: () => {
        field.value = field.value.slice(0, -1);
      },
    },
    title: () => "",
    url: () => "",
  };
  const errors = [];
  const live = new LiveInput((error) => errors.push(error.message));
  const send = ({ text, backspaces }) =>
    vm.runInNewContext(
      `(async () => { ${buildEditScript(text, backspaces)} })()`,
      {
        browser: { getPage: () => page },
        document: { activeElement: field },
        HTMLInputElement: Input,
        HTMLElement: Input,
      },
    );
  live.change(prepend ? "c" : "cd", send);
  await Promise.resolve();
  live.change(prepend ? "cd" : "", send);
  await live.enqueue(async () => {});
  if (prepend) {
    assert.deepEqual(errors, []);
    assert.equal(field.value, "cdab");
    return;
  }
  assert.equal(field.value, "abc");
  assert.match(errors[0], /limited/);
}
