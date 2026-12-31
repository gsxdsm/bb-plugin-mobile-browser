export function normalizeUserUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("URL cannot be empty");
  }
  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error(`Invalid URL: ${trimmed}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Only http:// and https:// URLs are allowed`);
  }
  return parsed.toString();
}

export function buildNavigateScript(
  action: "goto" | "back" | "forward" | "reload",
  url?: string,
): string {
  if (action === "goto") {
    const target = normalizeUserUrl(url ?? "");
    return `
const p = await browser.getPage("main");
await p.goto(${JSON.stringify(target)}, { waitUntil: "domcontentloaded", timeout: 20000 });
await new Promise((r) => setTimeout(r, 350));
return { url: p.url(), title: await p.title() };
`.trim();
  }
  if (action === "back") {
    return `
const p = await browser.getPage("main");
await p.goBack({ waitUntil: "domcontentloaded", timeout: 15000 }).catch(() => null);
await new Promise((r) => setTimeout(r, 250));
return { url: p.url(), title: await p.title() };
`.trim();
  }
  if (action === "forward") {
    return `
const p = await browser.getPage("main");
await p.goForward({ waitUntil: "domcontentloaded", timeout: 15000 }).catch(() => null);
await new Promise((r) => setTimeout(r, 250));
return { url: p.url(), title: await p.title() };
`.trim();
  }
  return `
const p = await browser.getPage("main");
await p.reload({ waitUntil: "domcontentloaded", timeout: 20000 }).catch(() => null);
await new Promise((r) => setTimeout(r, 300));
return { url: p.url(), title: await p.title() };
`.trim();
}

export function buildClickScript(xRatio: number, yRatio: number): string {
  return `
const p = await browser.getPage("main");
const isPlaywright = typeof p.setViewportSize === "function";
const vp = (isPlaywright ? p.viewportSize() : null)
  || (typeof p.viewport === "function" ? p.viewport() : null)
  || (await p.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight })));
const x = Math.max(0, Math.min(vp.width - 1, Math.round(${JSON.stringify(xRatio)} * vp.width)));
const y = Math.max(0, Math.min(vp.height - 1, Math.round(${JSON.stringify(yRatio)} * vp.height)));
await p.mouse.click(x, y);
await p.evaluate(({ x, y }) => {
  const el = document.elementFromPoint(x, y);
  if (!el || !(el instanceof Element)) return;
  const editable = el.matches('input, textarea, [contenteditable="true"], [contenteditable=""]')
    ? el
    : el.closest('input, textarea, [contenteditable="true"], [contenteditable=""]')
      || el.querySelector('input:not([type="hidden"]), textarea, [contenteditable="true"]');
  if (editable && editable instanceof HTMLElement) {
    editable.focus();
  }
}, { x, y });
await new Promise((r) => setTimeout(r, 200));
return { ok: true, url: p.url(), title: await p.title() };
`.trim();
}

export function buildScrollScript(
  deltaX: number,
  deltaY: number,
  xRatio = 0.5,
  yRatio = 0.5,
): string {
  return `
const p = await browser.getPage("main");
const isPlaywright = typeof p.setViewportSize === "function";
const vp = (isPlaywright ? p.viewportSize() : null)
  || (typeof p.viewport === "function" ? p.viewport() : null)
  || (await p.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight })));
const x = Math.max(1, Math.min(vp.width - 1, Math.round(${JSON.stringify(xRatio)} * vp.width)));
const y = Math.max(1, Math.min(vp.height - 1, Math.round(${JSON.stringify(yRatio)} * vp.height)));
const dx = ${JSON.stringify(deltaX)};
const dy = ${JSON.stringify(deltaY)};

const before = await p.evaluate(({ x, y, dx, dy }) => {
  let target = null;
  let el = document.elementFromPoint(x, y);
  while (el && el !== document.body && el !== document.documentElement) {
    const cs = window.getComputedStyle(el);
    const canY = (cs.overflowY === "auto" || cs.overflowY === "scroll") && el.scrollHeight > el.clientHeight + 1;
    const canX = (cs.overflowX === "auto" || cs.overflowX === "scroll") && el.scrollWidth > el.clientWidth + 1;
    if ((dy !== 0 && canY) || (dx !== 0 && canX)) {
      target = el;
      break;
    }
    el = el.parentElement;
  }
  return {
    winX: window.scrollX,
    winY: window.scrollY,
    elX: target ? target.scrollLeft : null,
    elY: target ? target.scrollTop : null,
  };
}, { x, y, dx, dy });

try {
  await p.mouse.move(x, y);
  if (typeof p.mouse.wheel === "function") {
    if (isPlaywright) {
      await p.mouse.wheel(dx, dy);
    } else {
      await p.mouse.wheel({ deltaX: dx, deltaY: dy });
    }
  }
} catch {
  // Fall back to DOM scrolling below
}
await new Promise((r) => setTimeout(r, 120));
await p.evaluate(({ x, y, dx, dy, before }) => {
  if (window.scrollX !== before.winX || window.scrollY !== before.winY) {
    return;
  }
  let el = document.elementFromPoint(x, y);
  while (el && el !== document.body && el !== document.documentElement) {
    const cs = window.getComputedStyle(el);
    const canY = (cs.overflowY === "auto" || cs.overflowY === "scroll") && el.scrollHeight > el.clientHeight + 1;
    const canX = (cs.overflowX === "auto" || cs.overflowX === "scroll") && el.scrollWidth > el.clientWidth + 1;
    if ((dy !== 0 && canY) || (dx !== 0 && canX)) {
      if (before.elX !== null && before.elY !== null && (el.scrollLeft !== before.elX || el.scrollTop !== before.elY)) {
        return;
      }
      const prevTop = el.scrollTop;
      const prevLeft = el.scrollLeft;
      el.scrollBy({ left: dx, top: dy, behavior: "instant" });
      if (el.scrollTop !== prevTop || el.scrollLeft !== prevLeft) {
        return;
      }
    }
    el = el.parentElement;
  }
  window.scrollBy({ left: dx, top: dy, behavior: "instant" });
}, { x, y, dx, dy, before });
await new Promise((r) => setTimeout(r, 120));
return { ok: true, url: p.url(), title: await p.title() };
`.trim();
}

export function buildEditScript(text: string, backspaces: number): string {
  return `
const p = await browser.getPage("main");
const ready = await p.evaluate(() => {
  const el = document.activeElement;
  if (el instanceof HTMLElement && (el.isContentEditable ||
    el.matches('textarea:enabled:not([readonly]), input:enabled:not([readonly]), iframe'))) return true;
  if (el !== document.body) return false;
  const search = document.querySelector('textarea[name="q"], input[name="q"], input[type="search"]');
  if (!(search instanceof HTMLElement) || !search.getClientRects().length) return false;
  search.focus();
  return document.activeElement === search;
});
if (!ready) throw new Error("Tap a text field before typing");
for (let i = 0; i < ${backspaces}; i++) await p.keyboard.press("Backspace");
const text = ${JSON.stringify(text)};
if (text) {
  const before = await p.evaluate(() => {
    const field = document.activeElement;
    if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return null;
    return { value: field.value, start: field.selectionStart, end: field.selectionEnd };
  });
  await p.keyboard.type(text);
  if (before && !(await p.evaluate(({ value, start, end, insert }) => {
    const after = document.activeElement?.value;
    if (start != null && end != null) {
      return after === value.slice(0, start) + insert + value.slice(end);
    }
    // Email inputs hide the caret. Removing a full insertion must restore the prior value.
    if (after?.length !== value.length + insert.length) return false;
    for (let i = after.indexOf(insert); i !== -1; i = after.indexOf(insert, i + 1)) {
      if (after.slice(0, i) + after.slice(i + insert.length) === value) return true;
    }
    return false;
  }, { ...before, insert: text }))) {
    throw new Error("The field changed or limited your text. Check the page before continuing.");
  }
}
return { ok: true, url: p.url(), title: await p.title() };
`.trim();
}

export function buildTypeScript(text: string, submit: boolean): string {
  return `
const p = await browser.getPage("main");
const text = ${JSON.stringify(text)};
await p.evaluate(() => {
  const isEditable = (el) =>
    el instanceof HTMLElement &&
    (el.matches('input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="checkbox"]):not([type="radio"]), textarea') ||
      el.isContentEditable);
  if (isEditable(document.activeElement)) return;
  const candidates = Array.from(
    document.querySelectorAll(
      'textarea[name="q"], input[name="q"], input[type="search"], input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="checkbox"]):not([type="radio"]), textarea, [contenteditable="true"]'
    )
  ).filter((el) => {
    if (!(el instanceof HTMLElement)) return false;
    const rect = el.getBoundingClientRect();
    const cs = window.getComputedStyle(el);
    return rect.width > 10 && rect.height > 10 && cs.visibility !== "hidden" && cs.display !== "none";
  });
  if (candidates[0] instanceof HTMLElement) {
    candidates[0].focus();
    candidates[0].click();
  }
});
await p.keyboard.type(text, { delay: 12 });
await p.evaluate((text) => {
  const el = document.activeElement;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    if (!el.value.includes(text)) {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      const next = (el.value || "") + text;
      if (setter) setter.call(el, next);
      else el.value = next;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }
}, text);
${submit ? 'await p.keyboard.press("Enter"); await new Promise((r) => setTimeout(r, 450));' : "await new Promise((r) => setTimeout(r, 120));"}
return { ok: true, url: p.url(), title: await p.title() };
`.trim();
}

export function buildKeyScript(key: string): string {
  return `
const p = await browser.getPage("main");
await p.keyboard.press(${JSON.stringify(key)});
await new Promise((r) => setTimeout(r, 180));
return { ok: true, url: p.url(), title: await p.title() };
`.trim();
}

export function buildViewportScript(preset: "mobile" | "desktop"): string {
  const size =
    preset === "mobile"
      ? { width: 390, height: 844 }
      : { width: 1280, height: 800 };
  return `
const p = await browser.getPage("main");
if (typeof p.setViewportSize === "function") {
  await p.setViewportSize(${JSON.stringify(size)});
} else if (typeof p.setViewport === "function") {
  await p.setViewport(${JSON.stringify(size)});
}
await new Promise((r) => setTimeout(r, 250));
return { ok: true, url: p.url(), title: await p.title() };
`.trim();
}

export function buildInspectPointScript(xRatio: number, yRatio: number): string {
  return `
const p = await browser.getPage("main");
const xRatio = ${JSON.stringify(xRatio)};
const yRatio = ${JSON.stringify(yRatio)};
const info = await p.evaluate(({ xRatio, yRatio }) => {
  const vw = Math.max(1, window.innerWidth);
  const vh = Math.max(1, window.innerHeight);
  const px = Math.max(0, Math.min(vw - 1, Math.round(xRatio * vw)));
  const py = Math.max(0, Math.min(vh - 1, Math.round(yRatio * vh)));
  const el = document.elementFromPoint(px, py);
  const result = {
    url: window.location.href.slice(0, 4096),
    title: (document.title || "").slice(0, 1024),
    viewport: { width: vw, height: vh },
    point: { xRatio, yRatio },
    element: null,
  };
  if (!el || !(el instanceof Element)) return result;

  function cssEscape(value) {
    if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
      return CSS.escape(value);
    }
    return value.replace(/[^a-zA-Z0-9_-]/g, "\\\\$&");
  }

  function buildSelector(node) {
    if (node.id) return "#" + cssEscape(node.id);
    const parts = [];
    let cur = node;
    for (let depth = 0; cur && cur.nodeType === 1 && depth < 6; depth++) {
      const tag = cur.tagName.toLowerCase();
      if (cur.id) {
        parts.unshift("#" + cssEscape(cur.id));
        break;
      }
      const testId = cur.getAttribute("data-testid");
      if (testId) {
        parts.unshift(tag + '[data-testid="' + testId.replace(/"/g, '\\\\"') + '"]');
        break;
      }
      let segment = tag;
      const parent = cur.parentElement;
      if (parent) {
        const sameTag = Array.from(parent.children).filter((c) => c.tagName === cur.tagName);
        if (sameTag.length > 1) {
          segment += ":nth-of-type(" + (sameTag.indexOf(cur) + 1) + ")";
        }
      }
      parts.unshift(segment);
      cur = parent;
    }
    return parts.join(" > ").slice(0, 2000);
  }

  const tagName = el.tagName.toLowerCase().slice(0, 64);
  const ariaLabel = el.getAttribute("aria-label") || "";
  const rawText = ((el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim()).slice(0, 400);
  const shortLabel = (ariaLabel || rawText || el.getAttribute("placeholder") || el.getAttribute("alt") || "").slice(0, 80);
  const idPart = el.id ? "#" + el.id.slice(0, 40) : "";
  const name = (shortLabel ? tagName + idPart + ' "' + shortLabel + '"' : tagName + idPart).slice(0, 200);

  const attrNames = ["id", "role", "aria-label", "name", "type", "href", "placeholder", "data-testid", "class"];
  const attributes = {};
  for (const attr of attrNames) {
    const val = el.getAttribute(attr);
    if (val && val.trim()) {
      attributes[attr] = val.trim().slice(0, 400);
    }
  }

  const rect = el.getBoundingClientRect();
  const cs = window.getComputedStyle(el);
  const styleKeys = ["color", "backgroundColor", "fontSize", "fontWeight", "display", "position", "borderRadius", "padding"];
  const styles = {};
  for (const key of styleKeys) {
    const val = cs[key];
    if (typeof val === "string" && val.trim()) {
      styles[key] = val.trim().slice(0, 400);
    }
  }

  result.element = {
    tagName,
    name,
    selector: buildSelector(el),
    text: rawText,
    attributes,
    rect: {
      x: Math.round(rect.left * 10) / 10,
      y: Math.round(rect.top * 10) / 10,
      width: Math.round(rect.width * 10) / 10,
      height: Math.round(rect.height * 10) / 10,
    },
    styles,
  };
  return result;
}, { xRatio, yRatio });
return info;
`.trim();
}
