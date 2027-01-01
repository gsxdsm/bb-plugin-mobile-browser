const PINCH_EVENTS = [
  "touchstart",
  "touchmove",
  "gesturestart",
  "gesturechange",
  "gestureend",
  "wheel",
] as const;

// App-wide pinch handlers (such as the Pinch Zoom plugin) listen on `document`
// in the capture phase and skip events that are already defaultPrevented. React
// handlers run too late for that, so claim our pinches on `window`, which
// captures first. Propagation continues: the stage still gets its own events.
export function claimPinches(
  win: Pick<Window, "addEventListener">,
  getArea: () => Pick<Node, "contains"> | null,
  signal: AbortSignal,
) {
  const claim = (event: Event) => {
    const area = getArea();
    if (!area) return;
    let targets = [event.target];
    if (event.type === "wheel") {
      if (!(event as WheelEvent).ctrlKey) return;
    } else if (event.type.startsWith("touch")) {
      const { touches } = event as TouchEvent;
      // One finger stays untouched, so taps and scrolls behave as before.
      if (touches.length < 2) return;
      targets = Array.from(touches, (touch) => touch.target);
    }
    if (!targets.some((target) => area.contains(target as Node | null))) return;
    if (event.cancelable) event.preventDefault();
  };
  for (const type of PINCH_EVENTS) {
    win.addEventListener(type, claim, { capture: true, passive: false, signal });
  }
}
