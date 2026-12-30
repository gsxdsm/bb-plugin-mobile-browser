Interactive mobile-first browser panel for **bb** that brings the desktop co-browsing and element-annotation experience to mobile (and desktop).

## What it adds

- **Shared live browser sessions:** Connects directly to your thread's `browser-automation` headless Chrome session on your connected Mac/host so you and the agent control the exact same page.
- **Control mode:** Tap to click, swipe to scroll (plus scroll buttons and wheel support), pinch with two fingers to zoom up to 4×, type into focused inputs, switch between Mobile (`390×844`) and Desktop (`1280×800`) viewports, and navigate with Back/Forward/Reload/URL bar.
- **Pin mode (DOM element annotations):** Tap any element on the live page to inspect it (`document.elementFromPoint`), highlight its bounding box, write a comment, and insert a numbered mention pill into the composer with full element metadata (CSS selector, text, attributes, computed styles) and an annotated screenshot.
- **Draw mode (freehand sketch):** Sketch directly on the live viewport with your finger, add a comment, and attach the composite annotated screenshot + mention pill into the composer.
- **One-tap entry points:** Available from the thread header/menu, the composer `+` menu, the thread side panel, and interactive `::mobile-browser{session="..."}` chat directives.
