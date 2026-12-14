// etude-cloudflare: the "Sign in to sync" notice for an expired Cloudflare Access session. App.tsx renders it
// (patches/0003-sync-signin-notice.patch).
// It sits in the page flow above the screen, so it pushes the screen down instead of covering the card or the answer
// buttons. It never takes focus and has no key handlers: 1-4 and Enter keep going to the study screen.
import { useEffect, useRef, useState, type RefObject } from "react";
import { CloudOff } from "lucide-react";
import { ACCESS_LOGIN_PATH, probeAccess, syncOnThisOrigin } from "@/etude-cf/access-session";
import { autoSync, STATUS_EVENT, syncStatus } from "@/lib/sync";
import { useI18n } from "@/lib/i18n";
import "./sync-signin-banner.css";

// Our own strings, so no Etude locale file needs a patch: Dutch for nl, English for every other language (as Etude
// itself falls back to English). The button reuses Etude's own shell.sync.signIn.
const TEXT = {
  en: { title: "Sign in to sync", hint: "Your sign-in expired, so your progress is only saved on this device." },
  nl: { title: "Log in om te syncen", hint: "Je login is verlopen, dus je voortgang staat alleen op dit apparaat." },
};

const EVERY_MS = 60_000;
const AT_MOST_MS = 10_000;

export function useAccessExpired() {
  const [expired, setExpired] = useState(false);
  const was = useRef(false);
  useEffect(() => {
    let live = true;
    let busy = false;
    let last = 0;
    const check = async (force = false) => {
      if (busy || document.visibilityState !== "visible") return;
      if (!force && Date.now() - last < AT_MOST_MS) return;
      busy = true;
      last = Date.now();
      try {
        const status = (await syncStatus()) as { configured?: boolean; kind?: string | null; server?: string | null } | null;
        if (!live) return;
        if (!syncOnThisOrigin(status, location.origin)) {
          was.current = false;
          setExpired(false);
          return;
        }
        const verdict = await probeAccess(location.origin);
        if (!live || verdict === "unknown") return;
        const now = verdict === "expired";
        // Signed in again: sync what waited on this device right away instead of at the next timer.
        if (was.current && !now) void autoSync();
        was.current = now;
        setExpired(now);
      } finally {
        busy = false;
      }
    };
    // Each sync status can come in bursts, so those check at most every 10 s; focus and coming online always check.
    const soon = () => void check();
    const now = () => void check(true);
    const visible = () => document.visibilityState === "visible" && void check(true);
    void check(true);
    const timer = window.setInterval(now, EVERY_MS);
    window.addEventListener("focus", now);
    window.addEventListener("online", now);
    window.addEventListener(STATUS_EVENT, soon);
    document.addEventListener("visibilitychange", visible);
    return () => {
      live = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", now);
      window.removeEventListener("online", now);
      window.removeEventListener(STATUS_EVENT, soon);
      document.removeEventListener("visibilitychange", visible);
    };
  }, []);
  return expired;
}

/** Screens that fill the viewport (100dvh) would end below it by the notice's height; sync-signin-banner.css takes it
 * off them through --sync-signin-h, so the answer buttons stay on screen. */
function useHeightOnRoot(el: RefObject<HTMLDivElement | null>, on: boolean) {
  useEffect(() => {
    const node = el.current;
    if (!on || !node) return;
    const root = document.documentElement;
    const set = () => root.style.setProperty("--sync-signin-h", `${Math.ceil(node.getBoundingClientRect().height)}px`);
    set();
    root.setAttribute("data-sync-signin-shown", "");
    const ro = new ResizeObserver(set);
    ro.observe(node);
    return () => {
      ro.disconnect();
      root.removeAttribute("data-sync-signin-shown");
      root.style.removeProperty("--sync-signin-h");
    };
  }, [el, on]);
}

export function SyncSignInBanner() {
  const { t, locale } = useI18n();
  const text = String(locale).toLowerCase().startsWith("nl") ? TEXT.nl : TEXT.en;
  const expired = useAccessExpired();
  const wrap = useRef<HTMLDivElement>(null);
  useHeightOnRoot(wrap, expired);
  if (!expired) return null;
  return (
    <div ref={wrap} className="sync-signin-wrap" role="status" aria-live="polite">
      <a
        className="sync-signin"
        href={ACCESS_LOGIN_PATH}
        data-sync-signin
        // A click must not leave the focus here, or Enter would sign in instead of reaching the card.
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.preventDefault();
          location.assign(new URL(ACCESS_LOGIN_PATH, location.origin).href);
        }}
      >
        <CloudOff aria-hidden className="sync-signin-icon" strokeWidth={2} />
        <span className="sync-signin-text">
          <strong>{text.title}</strong>
          <span>{text.hint}</span>
        </span>
        <span className="sync-signin-btn">{t("shell.sync.signIn")}</span>
      </a>
    </div>
  );
}
