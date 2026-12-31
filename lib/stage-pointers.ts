type Contact = Pick<PointerEvent, "pointerId" | "clientX" | "clientY">;

// A pinch owns both contacts. Once either ends, the remaining finger
// must never turn into a tap or join a later gesture.
export class StagePointers {
  private points = new Map<number, { x: number; y: number }>();

  reset() {
    this.points.clear();
  }

  down(e: Contact & Pick<PointerEvent, "isPrimary">) {
    // Recover even if the browser dropped all terminal events.
    if (e.isPrimary) this.reset();
    if (this.points.size >= 2) return false;
    this.points.set(e.pointerId, { x: e.clientX, y: e.clientY });
    return true;
  }

  move(e: Contact) {
    if (!this.points.has(e.pointerId)) return false;
    this.points.set(e.pointerId, { x: e.clientX, y: e.clientY });
    return true;
  }

  get pair() {
    return this.points.size === 2 ? Array.from(this.points.values()) : null;
  }

  end(id: number) {
    if (!this.points.has(id)) return "ignored";
    const result = this.points.size === 2 ? "pinch" : "single";
    this.reset();
    return result;
  }
}

// Lock the first deliberate movement so a diagonal drag cannot both pan
// the preview and send a scroll to the remote page.
export function controlDrag(
  locked: "pan" | "scroll" | null,
  zoom: number,
  dx: number,
  dy: number,
) {
  if (locked || Math.hypot(dx, dy) <= 14) return locked;
  return zoom > 1 && Math.abs(dx) > Math.abs(dy) ? "pan" : "scroll";
}
