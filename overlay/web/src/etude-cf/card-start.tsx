// etude-cloudflare: a card frame that doesn't start is loaded again and then shows "Card error", every load is logged,
// and a local frame is put up only once its HTML is there (patches/0002-card-frame-start-watchdog.patch, README "Own
// changes"). card-frame.tsx calls this module from a handful of one-line hooks; the behaviour itself lives here.
import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { etudeFetch, isLocal } from "@/lib/transport";
import type { SyncSeen } from "@/lib/sync";
import { syncing } from "./sync-state";

// ---------- timings ----------

// How long a card waits for its type's preferences before it starts without them. A request that hangs (the core busy
// or gone) would otherwise keep the card from starting, and every later card of that type with it. Well within the
// first START_TIMEOUTS_MS, so a card whose preferences hang starts instead of being loaded again.
const PREFS_TIMEOUT_MS = 500;

// A served card that hasn't started (no "mounted") this long after its frame was put up is loaded again, and then shows
// an error with a button to try again: a frame whose HTML, preferences or start never came would otherwise stay empty
// with nothing to say so. One time per load, each longer than the last, so a slow card that is fine still gets there.
// A card starts in well under 0.2 s (0.5 s on a CPU four times slower). Only time with the page visible counts.
const START_TIMEOUTS_MS = [1000, 2000, 4000];

// ---------- the load log ----------

// What each load of a served card did and when, kept in this browser to see afterwards which step a card that didn't
// start was stuck on: in the console, copy(etudeCardLog()). One line per load, the last LOG_MAX loads.
export type LoadNote = (step: string, now?: boolean) => void;
const LOG_KEY = "etude-card-log";
const LOG_MAX = 200;
let loadLog: string[][] | null = null;
let logTimer: ReturnType<typeof setTimeout> | undefined;
const loads = () => {
  if (!loadLog) {
    try {
      loadLog = JSON.parse(localStorage.getItem(LOG_KEY) ?? "[]");
    } catch {}
    if (!Array.isArray(loadLog)) loadLog = [];
  }
  return loadLog;
};
const saveLog = () => {
  clearTimeout(logTimer);
  try {
    localStorage.setItem(LOG_KEY, JSON.stringify(loads()));
  } catch {}
};
function startLoad(what: string): LoadNote {
  const t0 = performance.now();
  const line = [`${new Date().toISOString()} ${what}`];
  const log = loads();
  log.push(line);
  log.splice(0, log.length - LOG_MAX);
  return (step, now) => {
    line.push(`${Math.round(performance.now() - t0)} ${step}`);
    clearTimeout(logTimer);
    if (now) saveLog();
    else logTimer = setTimeout(saveLog, 1000);
  };
}
export const cardLog = () => loads().map((l) => l.join(" | ")).join("\n");
if (typeof window !== "undefined") {
  (window as { etudeCardLog?: () => string }).etudeCardLog = cardLog;
  window.addEventListener("pagehide", saveLog);
}
// Whether the core answers at all, noted when a card didn't start: a core that is busy (a sync) or gone looks the same
// from the card.
function probeCore(note: LoadNote) {
  const t0 = performance.now();
  const timer = setTimeout(() => note("core: no answer after 1 s", true), 1000);
  etudeFetch("/api/sync/status")
    .then((r) => r.json() as Promise<SyncSeen>)
    .then(
      (st) => note(`core answered in ${Math.round(performance.now() - t0)} ms (last sync ${st?.lastSync ?? "none"}${st?.media?.active ? ", media syncing" : ""})`, true),
      (e) => note(`core: ${e?.message ?? e}`, true),
    )
    .finally(() => clearTimeout(timer));
}

// ---------- the hook ----------

/** The frame's props this module reads (card-frame.tsx's Props). */
export interface StartProps {
  frameKey: string;
  src?: string;
  html?: string;
  mode?: string;
  className?: string;
  onReady?(ok: boolean): void;
  onError?(message: string): void;
}

type Tries = { key: string; n: number; from: number; failed: string | null };

/**
 * Etude's own cache of local frame HTML (card-frame.tsx, since 3.10.2): `cached(src)` is the HTML it already has (so a
 * card of a type seen before is put up on the first paint), `fetch(src)` asks the core and fills that cache.
 */
export type HtmlCache = { cached(src: string): string | undefined; fetch(src: string): Promise<string> };

/**
 * The start watchdog of one card frame. `loaded` is the frame's own "mounted" state; `forgetPrefs(src)` drops the
 * cached preferences of the card's type (a reload asks again). Returns:
 * - `loadKey`: the frame's key for this load (frameKey, then frameKey#1, #2 for loads again); the iframe, its message
 *   effect and useFieldOnScreen follow it, so a load again is a fresh frame.
 * - `html`: with no server, this load's HTML (null until it is here, through htmlCache on the first load), in place of the frame's own fetch: the frame is
 *   put up only once its HTML is there, with that HTML as its srcdoc from the start, so it navigates exactly once.
 *   A frame put up empty and given its HTML a few milliseconds later navigates two or three times in a row, and with
 *   the sandboxed frame in a process of its own (desktop Chrome, Brave) such a run can end on the empty document.
 * - `fieldKey`: the key for useFieldOnScreen.
 * - `messages(replayMounted)`: per message effect, a watcher for the card's messages (see CardMessages).
 * - `shield`: what to show instead of the frame (the error panel, or a placeholder while the HTML comes), or null.
 */
export function useCardStart(props: StartProps, loaded: boolean, forgetPrefs: (src: string | undefined) => void, height: number, htmlCache?: HtmlCache) {
  const latest = useRef(props);
  latest.current = props;
  const forget = useRef(forgetPrefs);
  forget.current = forgetPrefs;
  // `n` counts the loads of this frameKey, `from` is where the current run of tries began (Try again starts a new run),
  // `failed` why the last one gave up. Previews (galleries of many frames at once) are left as they were.
  const watched = !!props.src && props.html === undefined && props.mode !== "preview";
  const [tries, setTries] = useState<Tries>({ key: props.frameKey, n: 0, from: 0, failed: null });
  const run: Tries = tries.key === props.frameKey ? tries : { key: props.frameKey, n: 0, from: 0, failed: null };
  const loadKey = run.n ? `${props.frameKey}#${run.n}` : props.frameKey;
  const tryKey = useRef(loadKey);
  tryKey.current = loadKey;
  // This load's line in the card load log (see startLoad).
  const note = useRef<LoadNote>(() => {});
  // `key` is the load that failed: a late report from an earlier load changes nothing.
  const giveUp = useCallback((key: string, why: string) => {
    if (key !== tryKey.current) return;
    const p = latest.current;
    forget.current(p.src);
    const noteFailed = note.current;
    setTries((t) => {
      const cur = t.key === p.frameKey ? t : { key: p.frameKey, n: 0, from: 0, failed: null };
      if (cur.failed) return t;
      const sync = syncing() ? " (sync running)" : "";
      if (cur.n - cur.from < START_TIMEOUTS_MS.length - 1) {
        console.warn(`card frame ${p.src}: ${why}; loading it again`);
        noteFailed(`${why}${sync}; loading it again`, true);
        return { ...cur, n: cur.n + 1 };
      }
      console.error(`card frame ${p.src}: ${why}; giving up`);
      noteFailed(`${why}${sync}; giving up`, true);
      return { ...cur, failed: why };
    });
    probeCore(noteFailed);
  }, []);
  const failed = watched ? run.failed : null;
  const startTimeout = START_TIMEOUTS_MS[Math.min(run.n - run.from, START_TIMEOUTS_MS.length - 1)];
  useEffect(() => {
    if (!failed) return;
    latest.current.onReady?.(false);
    latest.current.onError?.(`the card didn't load (${failed})`);
  }, [failed]);
  const tryAgain = () => {
    forget.current(props.src);
    setTries({ key: props.frameKey, n: run.n + 1, from: run.n + 1, failed: null });
  };

  // The load log line. Declared before the effects that note steps (here and in card-frame.tsx), so it runs first.
  useEffect(() => {
    if (!watched || failed) return;
    note.current = startLoad(`${latest.current.src} ${loadKey} try ${run.n - run.from + 1}, waits ${startTimeout / 1000} s, page up ${Math.round(performance.now() / 1000)} s${syncing() ? ", sync running" : ""}${document.visibilityState === "hidden" ? ", tab hidden" : ""}`);
    return () => {
      note.current = () => {};
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watched, failed, loadKey]);

  // With no server (the core runs in this tab), a served frame can't be loaded by URL: its HTML is fetched from the
  // core and shown as srcdoc. The HTML is kept with the load (and src) it was fetched for.
  // The first load goes through Etude's own HTML cache (htmlCache): HTML it already has is used at once, and what it
  // fetches it keeps for the next card of the type. A load again asks the core itself, so a frame that didn't start
  // never gets the same cached HTML twice, and an error status from the core ends that load with its status.
  const local = isLocal() && !props.html && !!props.src;
  const docKey = `${loadKey} ${props.src}`;
  const cache = run.n === 0 ? htmlCache : undefined;
  const hit = local && cache ? cache.cached(props.src!) : undefined;
  const [localHtml, setLocalHtml] = useState<{ key: string; html: string } | null>(null);
  const html = local ? (localHtml?.key === docKey ? localHtml.html : hit ?? null) : null;
  const waitingForHtml = local && html === null;
  const cachedHit = hit !== undefined;
  useEffect(() => {
    if (!local) return;
    const noteHtml = note.current;
    if (cachedHit) return void noteHtml("html cached");
    let live = true;
    const key = loadKey;
    const doc = docKey;
    const src = latest.current.src!;
    noteHtml(cache ? "html asked (shared)" : "html asked");
    const text = cache
      ? cache.fetch(src).then((t) => (noteHtml("html here"), t))
      : etudeFetch(src).then((r) => {
          noteHtml(`html ${r.status}`);
          // An error page isn't the card: shown as the frame, it would never start.
          if (!r.ok) throw new Error(`the card's frame came back with ${r.status}`);
          return r.text();
        });
    text.then((t) => live && setLocalHtml({ key: doc, html: t })).catch((e) => live && giveUp(key, String(e?.message ?? e)));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [local, props.src, loadKey, docKey, giveUp]);

  // The watchdog: no "mounted" in time, load the frame again (or give up, see giveUp).
  useEffect(() => {
    if (!watched || loaded || failed) return;
    const key = loadKey;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      clearTimeout(timer);
      if (document.visibilityState === "hidden") return;
      timer = setTimeout(() => giveUp(key, `no start after ${startTimeout / 1000} s`), startTimeout);
    };
    arm();
    document.addEventListener("visibilitychange", arm);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", arm);
    };
  }, [watched, loaded, failed, loadKey, giveUp, startTimeout]);

  const watchedNow = useRef(watched);
  watchedNow.current = watched;
  const messages = (replayMounted: () => void) =>
    cardMessages(note.current, () => watchedNow.current, () => forget.current(latest.current.src), replayMounted);

  const shield = failed ? (
    <div
      role="alert"
      className={cn("flex w-full flex-col items-center justify-center gap-2 rounded-lg border border-destructive/40 p-6 text-center text-sm", props.className)}
      style={{ minHeight: Math.max(height, 120) }}
    >
      <p className="font-semibold">Card error</p>
      <p className="text-muted-foreground">This card didn't load ({failed}).</p>
      <div className="flex gap-2">
        <Button type="button" variant="outline" size="sm" onClick={tryAgain}>
          Try again
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => void navigator.clipboard?.writeText(cardLog()).catch(() => {})}>
          Copy load log
        </Button>
      </div>
    </div>
  ) : waitingForHtml ? (
    // Until this load's HTML is here, a placeholder of the same size instead of an empty frame.
    <div aria-hidden className={cn("block w-full", props.className)} style={{ height }} />
  ) : null;

  return { loadKey, html, fieldKey: waitingForHtml ? `${loadKey}:waiting` : loadKey, messages, shield };
}

/**
 * Watches one frame's messages for the load log, and holds back a served card's "mounted" while the card is 0 high:
 * such a card shows nothing, so it counts as started only once it reports a height (a card whose images or fonts come
 * in a moment later does), and until then the watchdog keeps going and loads it again, in the end showing "Card error"
 * instead of an empty card. `see(msg)` is called first for every message; true means drop it (a held "mounted"), and
 * `replayMounted` hands the frame its "mounted" once the height came. `prefs(p)` stops waiting for the type's
 * preferences after PREFS_TIMEOUT_MS (the card starts without them, and the next card asks again).
 */
function cardMessages(note: LoadNote, watched: () => boolean, forgetPrefs: () => void, replayMounted: () => void) {
  let started = false;
  let sized = false;
  // The last height the card reported, and whether it said "mounted" while that was 0.
  let lastSize = -1;
  let mountedAtZero = false;
  return {
    see(msg: { type?: unknown; ready?: unknown; message?: unknown; height?: unknown }): boolean {
      // Until the card started: each step (later ones say nothing about loading), and its first size.
      if (!started && (msg.type === "loaded" || msg.type === "ready-state" || msg.type === "mounted" || msg.type === "error")) {
        note(msg.type === "error" ? `card error: ${String(msg.message).slice(0, 120)}` : msg.type === "ready-state" ? `ready ${!!msg.ready}` : msg.type, msg.type === "error");
      }
      if (msg.type === "size") {
        if (!sized) note(`size ${msg.height}`);
        sized = true;
        if (typeof msg.height === "number") {
          lastSize = msg.height;
          if (mountedAtZero && !started && msg.height > 0) {
            mountedAtZero = false;
            started = true;
            note(`size ${msg.height}, started`);
            // After the frame has handled this size message.
            queueMicrotask(replayMounted);
          }
        }
      }
      if (msg.type !== "mounted") return false;
      if (!started && lastSize === 0 && watched()) {
        if (!mountedAtZero) note("mounted at size 0: not started until it has a height");
        mountedAtZero = true;
        return true;
      }
      started = true;
      return false;
    },
    prefs(prefs: Promise<Record<string, unknown>>): Promise<Record<string, unknown>> {
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          // Ask again for the next card instead of waiting on the same request.
          forgetPrefs();
          note(`prefs: none after ${PREFS_TIMEOUT_MS} ms, starting without`);
          resolve({});
        }, PREFS_TIMEOUT_MS);
        const done = (p: Record<string, unknown>) => {
          clearTimeout(timer);
          note("prefs");
          resolve(p);
        };
        void prefs.then(done, () => done({}));
      });
    },
  };
}
