// etude-cloudflare: keys the app offers to the card (patches/0001-app-keys-to-card.patch, README "Own changes").
// runtime.js calls these from two one-line hooks: forwardKeys() skips an offered key, and the "key" message answers
// with offerKey(). Everything else about the feature lives here, so an Etude release only has to keep those hooks.

// Keys the app offered to the card already went through the app: they aren't forwarded back to it.
const offered = new WeakSet();

/** Whether `e` is a keydown this module dispatched for the app (forwardKeys() leaves those alone). */
export const isOfferedKey = (e) => offered.has(e);

/**
 * Enter or Space pressed while the focus is in the app, outside this frame. Only a card that asks for it (an element
 * with `data-etude-keys`) gets it, as a keydown on its focused element (the body when that is a field, so a half-typed
 * answer isn't submitted); every other card leaves the key to the app as before. A single 1-9 or a-i (the app offers
 * these in answer mode only) goes only to a card where such an element names it, as `data-etude-keys="1234abcd"`
 * (either case); an empty attribute still means Enter and Space alone. Returns whether the card called
 * preventDefault(); if not, the app handles the key itself.
 */
export function offerKey(msg) {
  const choice = typeof msg.key === "string" && /^[1-9a-i]$/i.test(msg.key);
  if (msg.key !== "Enter" && msg.key !== " " && !choice) return false;
  const asking = [...document.querySelectorAll("[data-etude-keys]")];
  if (!asking.length) return false;
  if (choice && !asking.some((el) => (el.getAttribute("data-etude-keys") || "").toLowerCase().includes(msg.key.toLowerCase()))) return false;
  const a = document.activeElement;
  const typing = a instanceof HTMLElement && (a.matches("input, textarea, select, [contenteditable]") || a.isContentEditable);
  const target = a instanceof HTMLElement && a !== document.documentElement && !typing ? a : document.body;
  const ev = new KeyboardEvent("keydown", {
    key: msg.key,
    code: msg.key === "Enter" ? "Enter" : msg.key === " " ? "Space" : /\d/.test(msg.key) ? "Digit" + msg.key : "Key" + msg.key.toUpperCase(),
    shiftKey: !!msg.shift,
    altKey: !!msg.alt,
    ctrlKey: !!msg.ctrl,
    metaKey: !!msg.meta,
    bubbles: true,
    cancelable: true,
    composed: true,
  });
  offered.add(ev);
  target.dispatchEvent(ev);
  return ev.defaultPrevented;
}
