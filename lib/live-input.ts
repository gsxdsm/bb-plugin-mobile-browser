const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const characters = (value: string) =>
  Array.from(segmenter.segment(value), (s) => s.segment);

export function removeLast(value: string) {
  return characters(value).slice(0, -1).join("");
}

// The remote caret stays at the end of our inserted run. Replace only the
// changed suffix, including when a phone keyboard corrects a previous word.
export function editDelta(before: string, after: string) {
  const old = characters(before);
  const next = characters(after);
  let i = 0;
  while (i < old.length && old[i] === next[i]) i++;
  return { backspaces: old.length - i, text: next.slice(i).join("") };
}

export class LiveInput {
  private tail = Promise.resolve();
  private pending?: { before: string; after: string };
  private value = "";
  private generation = 0;

  private onError: (error: unknown) => void;
  constructor(onError: (error: unknown) => void) {
    this.onError = onError;
  }

  reset() {
    this.generation++;
    this.pending = undefined;
    this.value = "";
  }

  // Seal the current batch before a tap, navigation, or explicit key.
  enqueue(action: () => Promise<unknown>) {
    this.pending = undefined;
    this.value = "";
    const generation = this.generation;
    this.tail = this.tail.then(async () => {
      if (generation !== this.generation) return;
      try {
        await action();
      } catch (error) {
        if (generation === this.generation) {
          this.reset();
          this.onError(error);
        }
      }
    });
    return this.tail;
  }

  change(
    value: string,
    send: (edit: ReturnType<typeof editDelta>) => Promise<unknown>,
  ) {
    if (this.pending) {
      this.pending.after = value;
    } else {
      const batch = { before: this.value, after: value };
      this.enqueue(async () => {
        if (this.pending === batch) this.pending = undefined;
        const edit = editDelta(batch.before, batch.after);
        if (edit.backspaces || edit.text) await send(edit);
      });
      this.pending = batch;
    }
    this.value = value;
  }
}
