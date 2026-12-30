---
name: mobile-browser
description: "Co-browse live web pages with the user from bb mobile (and desktop) using the Mobile Browser plugin, sharing the thread's headless browser session and receiving element or sketch annotations."
---

# Mobile Browser

The **Mobile Browser** plugin brings an interactive, touch-friendly browser panel into any bb thread so the user can co-browse with you on mobile (or desktop), tap/scroll/type directly into the live page, and drop element or freehand sketch annotations into the composer.

## Shared sessions with `browser-automation`

Mobile Browser runs on top of the thread's `browser-automation` headless session — you and the user share the **exact same live browser**.

Check if the user already has a Mobile Browser session open in this thread:

```sh
bb mobile-browser status --json
```

- If `activeSession` is present, reuse its `id` with `bb browser-automation run <session-id> --script ...` so the user sees your changes live in their Mobile Browser panel.
- If you open a new headless session with `bb browser-automation open --backend local --headless --machine <host> --json`, you can invite the user to take control or annotate on mobile by emitting the standalone directive on its own line:

```md
::mobile-browser{session="<session-id>"}
```

(Do not wrap the directive in backticks or a code fence when outputting it to the user.)

## Understanding mobile annotations

When the user pins an element or sketches on the Mobile Browser viewport, bb attaches a resolved `# Mobile browser annotation N` context block to their message containing:
- The user's comment
- Page URL, title, and viewport dimensions
- Exact selected element name, CSS selector, text, attributes, bounding box, and computed styles (for element pins)
- An annotated screenshot showing the numbered pin and/or freehand drawing
