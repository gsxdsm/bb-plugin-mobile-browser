# Mobile Browser (`bb-plugin-mobile-browser`)

Interactive mobile-first browser panel for **bb** that lets you co-browse live with agents, tap/scroll/type directly on the page, and pin DOM elements or draw freehand sketch annotations straight into the thread composer.

## Features

- **Shared live sessions:** Runs on top of `browser-automation` headless Chrome sessions on your connected Mac/host — both you and the agent control the exact same page.
- **Mobile-first controls:**
  - **Control mode:** Tap to click at exact coordinates (with tap ripple feedback), pinch to zoom, drag left or right to pan while zoomed, swipe vertically to scroll (or use Scroll Up/Down), type and backspace live in the focused field (Enter submits), switch between Mobile (`390×844`) and Desktop (`1280×800`) viewports, and navigate with Back/Forward/Reload/URL bar.
  - **Pin mode:** Tap any element on the live page to inspect it (`document.elementFromPoint`), highlight its bounding box, attach a comment, and drop a numbered pin + real composer mention pill (with CSS selector, text, attributes, computed styles, and an annotated screenshot).
  - **Draw mode:** Sketch freehand directly on the live page with your finger, add a comment, and send the annotated composite screenshot + mention pill straight to the agent.
- **One-tap access everywhere:** Open from the thread header/menu (**Mobile Browser**), the composer `+` menu, the thread side panel, or an agent's `::mobile-browser{session="..."}` card in chat.

## CLI

```sh
bb mobile-browser status [--thread <threadId>] [--json]
```
