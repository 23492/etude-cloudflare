// etude-cloudflare: keys pressed while the focus is in the app go to the card first when it asks for them
// (patches/0001-app-keys-to-card.patch, README "Own changes"; the card side is runtime/etude-cf-keys.js).
// card-frame.tsx and study.tsx reach this module through one-line hooks only.
import { useCallback, useMemo, useRef, type RefObject } from "react";

/** A key the app offers to the card (see `CardFrameHandle.key`). */
export interface AppKey {
  key: string;
  shift: boolean;
  alt: boolean;
  ctrl: boolean;
  meta: boolean;
}

declare module "@/components/card-frame" {
  interface CardFrameHandle {
    /** Offers a key pressed while the focus is in the app to a card that asked for such keys (`data-etude-keys`).
     * Resolves true when the card called `preventDefault()` on it; false otherwise, or when it doesn't answer. */
    key(key: AppKey): Promise<boolean>;
  }
}

/**
 * The card-frame side: `key` (for the frame's handle) posts a key to the card and waits at most 200 ms for its
 * "key-result", which the frame's message handler passes to `result`.
 */
export function useAppKeys(iframe: RefObject<HTMLIFrameElement | null>) {
  const waiting = useRef(new Map<number, (handled: boolean) => void>());
  return useMemo(() => ({
    key: (k: AppKey) => new Promise<boolean>((resolve) => {
      const req = Math.random();
      const done = (handled: boolean) => { waiting.current.delete(req); resolve(handled); };
      waiting.current.set(req, done);
      iframe.current?.contentWindow?.postMessage({ etude: 1, type: "key", req, key: k.key, shift: k.shift, alt: k.alt, ctrl: k.ctrl, meta: k.meta }, "*");
      setTimeout(() => done(false), 200);
    }),
    result: (msg: { req?: unknown; handled?: unknown }) => {
      waiting.current.get(msg.req as number)?.(msg.handled === true);
    },
  }), [iframe]);
}

/** What the study page knows when a key comes in; read when the key comes, so it is always the current state. */
export interface StudyKeyState {
  /** The card frame that is up (the back one while flipped), or null. */
  frame: { key(k: AppKey): Promise<boolean> } | null;
  phase: string;
  /** A menu, the chat or a flip is in the way: the key stays with the app. */
  blocked: boolean;
  /** Bumped for every new card: a key the card hands back after its card is gone is dropped. */
  cardGen: { current: number };
  onKey(key: string): void;
}

/**
 * The study page side. Returns `offer(e, target)`, called by the page's keydown handler just before it acts on a plain
 * key: true means the key went to the card (which answers asynchronously; when it didn't use the key, the page's own
 * onKey gets it then, if the same card is still up) and the handler stops there.
 */
export function useAppKeyOffer(state: () => StudyKeyState) {
  const latest = useRef(state);
  latest.current = state;
  return useCallback((e: KeyboardEvent, target: Element | null | undefined) => {
    const s = latest.current();
    const live = s.frame;
    // Enter or Space with the focus in the app (the sidebar, the page) goes to the card first when it asks for keys
    // (data-etude-keys); the app acts on it only when the card didn't use it.
    const offerable = !s.blocked && !!live
      && !target?.closest("select, button, a[href], summary, [role=button], [role=link], [role=menuitem], [role=option], dialog, [role=dialog], [role=alertdialog]");
    // A single 1-9 or a-i in answer mode (a multiple-choice card picks an option with it) goes the same way, to a card
    // whose data-etude-keys names it. Not in result mode: there 1-4 rate the card.
    if (!offerable || !live) return false;
    if (!(((e.key === "Enter" || e.key === " ") && (s.phase === "answer" || s.phase === "result")) || (/^[1-9a-i]$/i.test(e.key) && s.phase === "answer"))) return false;
    const k = { key: e.key, shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey, meta: e.metaKey };
    const gen = s.cardGen.current;
    void live.key(k).then((handled) => {
      const now = latest.current();
      if (!handled && gen === now.cardGen.current) now.onKey(k.key);
    });
    return true;
  }, []);
}
