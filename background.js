import { api } from "./lib/browser-api.js";
/**
 * Hard Refresh — click the toolbar icon and the current tab reloads without the
 * cache. That is the whole interaction: no popup, no menu to get past.
 *
 * Alternatives for the same job: the keyboard shortcut (the Settings page prints
 * the key the browser actually assigned — it is not always the suggested one), or
 * right-click → Hard refresh.
 *
 * Rules this file follows:
 *   · browsingData is an OPTIONAL permission, asked for on the Settings page and
 *     withdrawable there. It is NEVER requested from here: a service worker has no
 *     user gesture, so chrome.permissions.request from this file is silently
 *     declined by the browser. The page that took the click asks; this file only
 *     reads the result.
 *   · One code path serves the icon, the menu and the shortcut, so the three
 *     cannot drift apart.
 *   · The active tab only. This extension never touches any other tab.
 *   · chrome.* is reached only through lib/browser-api.js.
 */

const DEFAULTS = { alsoCookies: false };

async function settings() {
  const stored = await api.storage.local.get(DEFAULTS);
  return { ...DEFAULTS, ...stored };
}

async function clearForOrigin(origin, { cookies }) {
  // `cache` is the HTTP cache — the one the "clear cache" option names — and it is
  // origin-scoped just like cookies. cacheStorage alone would leave every other
  // page of the same site cached, which is not what the option promises.
  await api.browsingData.remove(
    { origins: [origin], since: 0 },
    { cache: true, cacheStorage: true, cookies: !!cookies },
  );
}

/** Reload one tab, ignoring the cache; optionally its cache and cookies first. */
async function hardRefresh(tab, opts = {}) {
  if (!tab || typeof tab.id !== "number") return { ok: false, reason: "no tab" };
  const { alsoCookies } = { ...(await settings()), ...opts };
  let cleared = false;
  if (alsoCookies) {
    const granted = await api.permissions.contains({ permissions: ["browsingData"] });
    if (granted) {
      try {
        await clearForOrigin(new URL(tab.url).origin, { cookies: true });
        cleared = true;
      } catch (e) { /* an unparseable url still reloads */ }
    }
  }
  await api.tabs.reload(tab.id, { bypassCache: true });
  await flash(tab.id, "OK");
  return { ok: true, cleared };
}

/**
 * Run one hard refresh and never let its failure escape. A worker event listener
 * has no caller to hand a rejection to, so an unhandled one lands in the
 * extension's own error console (and, on a toolbar whose tab just closed, the
 * reload can reject). Swallowing it here keeps the log clean without hiding the
 * success path.
 */
function runRefresh(tab, opts) {
  return hardRefresh(tab, opts).catch(() => ({ ok: false, reason: "reload failed" }));
}

async function flash(tabId, text) {
  try {
    await api.action.setBadgeText({ tabId, text });
    await api.action.setBadgeBackgroundColor({ tabId, color: text === "OK" ? "#16a34a" : "#d92b3d" });
    setTimeout(() => { api.action.setBadgeText({ tabId, text: "" }).catch(() => {}); }, 1200);
  } catch (e) { /* tab gone */ }
}

/* ------------------------------------------------------------ toolbar icon -- */
/* A single-colour ring so it reads on any toolbar: white for dark themes, black
 * for light ones. Where the engine exposes matchMedia (a Firefox background page)
 * the icon follows the browser theme live. A Chrome service worker has no window
 * and no matchMedia at all, so it cannot see the theme itself: a PAGE reports it,
 * and the manifest default is the black (light-toolbar) variant so the first paint
 * is right before any page has spoken. */
const ICONS = { white: {}, black: {} };
for (const variant of ["white", "black"]) {
  for (const size of [16, 48, 128]) ICONS[variant][size] = `icons/${variant}-${size}.png`;
}

/** The theme query, if this engine has one. A Chrome service worker does not. */
function themeQuery() {
  try {
    if (typeof matchMedia === "function") return matchMedia("(prefers-color-scheme: dark)");
    if (typeof self !== "undefined" && typeof self.matchMedia === "function") return self.matchMedia("(prefers-color-scheme: dark)");
  } catch (e) { /* not available */ }
  return null;
}

/** What a page told us the toolbar looks like. A Chrome service worker cannot see it itself. */
const THEME_KEY = "darkTheme";
let darkTheme = null;                                  // null = no page has reported yet
async function rememberTheme(dark) {
  darkTheme = !!dark;
  try { await api.storage.local.set({ [THEME_KEY]: darkTheme }); } catch (e) { /* storage off */ }
  await applyThemeIcon();
}
async function loadTheme() {
  try { const r = await api.storage.local.get(THEME_KEY); darkTheme = typeof r[THEME_KEY] === "boolean" ? r[THEME_KEY] : null; }
  catch (e) { darkTheme = null; }
}

async function applyThemeIcon() {
  // Where matchMedia exists (a Firefox background page) the LIVE theme is authoritative
  // and wins. A Chrome service worker can only use the last theme a PAGE reported; until
  // one has, assume the LIGHT toolbar Chrome ships with (black ring) — the manifest default.
  const mm = themeQuery();
  let useDark;
  if (mm) {
    try { useDark = !!mm.matches; } catch (e) { useDark = darkTheme === null ? false : darkTheme; }
  } else {
    useDark = darkTheme === null ? false : darkTheme;
  }
  try {
    await api.action.setIcon({ path: useDark ? ICONS.white : ICONS.black });
  } catch (e) { /* the manifest icon stays */ }
}

/**
 * Restore the last reported theme, then paint. This must run on EVERY worker start, not
 * only on install: MV3 workers are killed when idle, so an in-memory `darkTheme` alone is
 * forgotten after a restart and the icon silently falls back to the light default — even
 * though the page's report is sitting in storage. Hence the top-level call below, plus
 * the install/startup hooks.
 */
async function startTheme() {
  await loadTheme();
  await applyThemeIcon();
}

api.runtime.onInstalled.addListener(startTheme);
api.runtime.onStartup.addListener(startTheme);
startTheme();
try {
  const watch = themeQuery();
  // A Chrome service worker has no window and no matchMedia at all: this used to throw
  // at the top level on every worker start. Only listen where the engine can answer.
  try { if (watch && watch.addEventListener) watch.addEventListener("change", applyThemeIcon); } catch (e) { /* nothing to watch */ }
} catch (e) { /* no window / no listener support: the icon is still right at startup */ }

/* --------------------------------------------- the one interaction that matters */
api.action.onClicked.addListener((tab) => { runRefresh(tab); });

api.commands.onCommand.addListener(async (command) => {
  if (command === "hard-refresh-tab") {
    const [tab] = await api.tabs.query({ active: true, currentWindow: true });
    await runRefresh(tab);
  }
});

api.runtime.onInstalled.addListener(() => {
  // Rebuild the menu from scratch. onInstalled fires again on every update (and on an
  // unpacked reload), and creating an item whose id already exists fails with
  // "Cannot create item with duplicate id" — which lands in the extension's Errors page.
  api.contextMenus.removeAll(() => {
    api.contextMenus.create({ id: "hard-refresh", title: "Hard refresh (bypass cache)", contexts: ["page", "frame"] });
  });
});

api.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "hard-refresh") runRefresh(tab);
});

/* ----------------------------------------------------------------- settings -- */
api.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => {
    try {
      switch (msg && msg.type) {
        case "state": {
          const granted = await api.permissions.contains({ permissions: ["browsingData"] });
          reply({ ok: true, granted, ...(await settings()) });
          return;
        }
        /* There is deliberately NO "grant" case here. chrome.permissions.request
         * must run in the page that took the user's click — the Settings page asks
         * for it directly. A request from this worker is refused by the browser
         * ("This function must be called during a user gesture"), which is exactly
         * how the button used to look broken. */
        case "delete-all-cookies": {
          const granted = await api.permissions.contains({ permissions: ["browsingData"] });
          if (!granted) { reply({ ok: false, reason: "permission" }); return; }
          await api.browsingData.remove({ since: 0 }, {
            cookies: true, cache: true, cacheStorage: true, localStorage: true, indexedDB: true, serviceWorkers: true,
          });
          reply({ ok: true });
          return;
        }
        case "theme": { await rememberTheme(msg.dark); reply({ ok: true, dark: darkTheme }); return; }
        case "set-setting": {
          await api.storage.local.set({ [msg.key]: msg.value });
          reply({ ok: true, ...(await settings()) });
          return;
        }
        default:
          reply({ ok: false, reason: "unknown message" });
      }
    } catch (e) {
      reply({ ok: false, reason: String((e && e.message) || e) });
    }
  })();
  return true;
});
