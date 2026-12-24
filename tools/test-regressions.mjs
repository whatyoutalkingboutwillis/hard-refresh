/**
 * Regression tests for the service-worker side of Hard Refresh. No browser:
 * background.js is imported with a stubbed `chrome`, and the listeners it
 * registers are invoked directly. Run with:
 *
 *   node tools/test-regressions.mjs
 *
 * Every check below fails on the pre-1.4.1 code and passes on the fixed code.
 */
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

/* This gate itself needs no third-party module, but the suite declares one dev
 * dependency (ws) for the load test; whichever gate runs first on a fresh clone
 * installs it, so the repo never depends on a node_modules outside itself. */
const ROOT = fileURLToPath(new URL("..", import.meta.url));
if (!existsSync(join(ROOT, "node_modules", "ws"))) {
  console.log("installing the dev dependency (ws) ...");
  execFileSync("npm", ["install", "--no-save", "--no-audit", "--no-fund"], { cwd: ROOT, stdio: "inherit" });
}

let failed = 0;
const check = (name, ok, detail) => {
  console.log((ok ? "PASS  " : "FAIL  ") + name + (ok ? "" : "  got: " + JSON.stringify(detail)));
  if (!ok) failed += 1;
};
const tick = () => new Promise((r) => setTimeout(r, 0));

/* ------------------------------------------------------------- chrome stub -- */
const calls = { reload: [], remove: [], request: [], contains: 0, setIcon: [], menuErr: [] };
const listeners = { clicked: [], command: [], menu: [], message: [], installed: [], startup: [] };
const cfg = { alsoCookies: false, granted: true, reloadRejects: false, storedTheme: null, storageThrows: false, tab: { id: 7, url: "https://example.com/page" } };
const listenersFor = (arr) => ({ addListener: (fn) => arr.push(fn) });
const menuIds = new Set();

globalThis.chrome = {
  storage: {
    local: {
      // get() is called two ways: with an object of setting defaults, and with the bare
      // "darkTheme" key. Both shapes must answer like the real API.
      get: async (keys) => {
        if (cfg.storageThrows) throw new Error("storage unavailable");
        return keys === "darkTheme"
          ? (cfg.storedTheme === null ? {} : { darkTheme: cfg.storedTheme })
          : { ...(keys || {}), alsoCookies: cfg.alsoCookies };
      },
      set: async () => {},
    },
  },
  permissions: {
    contains: async () => { calls.contains += 1; return cfg.granted; },
    request: async (opts) => { calls.request.push(opts); return false; },
    remove: async () => true,
  },
  tabs: {
    reload: async (id, opts) => {
      calls.reload.push({ id, opts });
      if (cfg.reloadRejects) throw new Error("No tab with id: " + id);
      return undefined;
    },
    query: async () => [cfg.tab],
  },
  browsingData: {
    remove: async (opts, types) => { calls.remove.push({ opts, types }); },
  },
  action: {
    onClicked: listenersFor(listeners.clicked),
    setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {},
    setIcon: async (opts) => { calls.setIcon.push(opts); },
  },
  commands: { onCommand: listenersFor(listeners.command) },
  contextMenus: {
    create: (opts) => { if (menuIds.has(opts.id)) calls.menuErr.push("duplicate id: " + opts.id); else menuIds.add(opts.id); },
    removeAll: (cb) => { menuIds.clear(); if (typeof cb === "function") cb(); },
    onClicked: listenersFor(listeners.menu),
  },
  runtime: {
    onInstalled: listenersFor(listeners.installed),
    onStartup: listenersFor(listeners.startup),
    onMessage: listenersFor(listeners.message),
    getManifest: () => ({ version: "test" }),
    lastError: undefined,
  },
};

await import(new URL("../background.js", import.meta.url).href);

/* 1. the click reloads the active tab and BYPASSES THE CACHE ---------------- */
calls.reload.length = 0;
listeners.clicked[0]({ id: 7, url: "https://example.com/page" });
await tick();
check("the toolbar click reloads the tab with bypassCache:true",
  calls.reload.length === 1 && calls.reload[0].id === 7 && calls.reload[0].opts && calls.reload[0].opts.bypassCache === true,
  calls.reload);

/* 2. "Also clear cache and cookies" must clear the HTTP CACHE, scoped to the site */
cfg.alsoCookies = true; cfg.granted = true; calls.remove.length = 0; calls.reload.length = 0;
listeners.clicked[0]({ id: 7, url: "https://example.com/some/page?x=1" });
await tick(); await tick();
const removal = calls.remove[0];
check("clearing a site includes the HTTP cache (cache:true), not just CacheStorage",
  !!removal && removal.types && removal.types.cache === true && removal.types.cacheStorage === true,
  removal && removal.types);
check("the clear is scoped to the tab's own origin (scheme+host, no path)",
  !!removal && Array.isArray(removal.opts.origins) && removal.opts.origins.length === 1 && removal.opts.origins[0] === "https://example.com",
  removal && removal.opts);

/* 3. a reload that rejects must NOT raise an unhandled rejection ------------- */
cfg.alsoCookies = false; cfg.reloadRejects = true;
const seen = [];
const onUnhandled = (reason) => seen.push(String((reason && reason.message) || reason));
process.on("unhandledRejection", onUnhandled);
listeners.clicked[0]({ id: 7, url: "https://example.com/" });
listeners.menu[0]({ menuItemId: "hard-refresh" }, { id: 7, url: "https://example.com/" });
await tick(); await tick(); await tick();
process.removeListener("unhandledRejection", onUnhandled);
check("a failed reload (tab gone) does not escape as an unhandled rejection", seen.length === 0, seen);

/* 4. the WORKER must never request the optional permission ------------------ */
calls.request.length = 0;
const reply = await new Promise((resolve) => { listeners.message[0]({ type: "grant" }, {}, resolve); });
await tick();
check("the worker does not call chrome.permissions.request (a worker has no gesture)",
  calls.request.length === 0, calls.request);
check("the worker answers an unknown/legacy message instead of failing silently",
  reply && reply.ok === false && typeof reply.reason === "string", reply);

/* 5. the repo rule: chrome.* is reached only through lib/browser-api.js ------ */
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
const directApi = [];
for (const rel of ["background.js", "options.js"]) {
  const src = stripComments(readFileSync(fileURLToPath(new URL("../" + rel, import.meta.url)), "utf8"));
  if (/\b(chrome|browser)\s*\./.test(src)) directApi.push(rel);
}
check("no shipped file reaches chrome.*/browser.* directly (only lib/browser-api.js may)",
  directApi.length === 0, directApi);

/* 6-8. the toolbar icon's theme path ------------------------------------------
 * The worker cannot see the toolbar itself: a page reports the theme, the worker stores
 * it, and a fresh worker start must restore it. A bug left the value in storage but
 * forgotten in memory after every restart, and another ignored matchMedia entirely. */
const settle = async () => { for (let i = 0; i < 4; i += 1) await tick(); };
const iconOf = (call) => String((((call || {}).path) || {})["16"] || "");

globalThis.matchMedia = undefined;                 // a Chrome service worker has none
cfg.storedTheme = true;                            // a page reported a dark toolbar last session
calls.setIcon.length = 0;
await import(new URL("../background.js?theme-restore", import.meta.url).href);
await settle();
check("a worker start restores the theme a page last reported (dark → white ring), not the light default",
  calls.setIcon.length > 0 && /white/.test(iconOf(calls.setIcon.at(-1))), calls.setIcon);

globalThis.matchMedia = () => ({ matches: true, addEventListener() {}, addListener() {} }); // Firefox background page, dark toolbar
cfg.storedTheme = null;                            // nothing stored yet
calls.setIcon.length = 0;
await import(new URL("../background.js?theme-live", import.meta.url).href);
await settle();
check("where matchMedia exists (a Firefox background page) the LIVE theme wins over any stored value",
  calls.setIcon.length > 0 && /white/.test(iconOf(calls.setIcon.at(-1))), calls.setIcon);
delete globalThis.matchMedia;

// storage unavailable: the icon must still be painted (light default) and nothing may escape
globalThis.matchMedia = undefined;
cfg.storageThrows = true;
calls.setIcon.length = 0;
const escaped = [];
const onUnhandledStorage = (r) => escaped.push(String((r && r.message) || r));
process.on("unhandledRejection", onUnhandledStorage);
await import(new URL("../background.js?theme-nostorage", import.meta.url).href);
await settle();
process.removeListener("unhandledRejection", onUnhandledStorage);
cfg.storageThrows = false;
check("with storage unavailable the worker still paints the default (black) and raises nothing",
  calls.setIcon.length > 0 && /black/.test(iconOf(calls.setIcon.at(-1))) && escaped.length === 0,
  { icons: calls.setIcon, escaped });

/* 8. onInstalled fires again on update: the menu must be rebuilt, never duplicated --- */
calls.menuErr.length = 0;
menuIds.clear();
for (const f of listeners.installed) f();
await settle();
for (const f of listeners.installed) f();
await settle();
check("rebuilding the context menu on a second install/update does not fail with a duplicate id",
  calls.menuErr.length === 0, calls.menuErr);
check("exactly one Hard refresh menu item exists after the rebuild",
  menuIds.size === 1 && menuIds.has("hard-refresh"), [...menuIds]);

/* 9. lib/browser-api.js bridges Firefox promises to Chrome-style callbacks ----- */
{
  const savedChrome = globalThis.chrome;
  delete globalThis.chrome;
  globalThis.browser = {
    runtime: { sendMessage: (m) => Promise.resolve({ ok: true, echo: m }) },
    permissions: { contains: () => Promise.resolve(true) },
    storage: { local: { get: () => Promise.resolve({}) } },
  };
  const { api: ff } = await import(new URL("../lib/browser-api.js?ff-bridge", import.meta.url).href);
  const bridged = await new Promise((resolve) => ff.runtime.sendMessage({ t: 1 }, resolve));
  check("the Firefox bridge feeds a Chrome-style callback from the promise (sendMessage)",
    !!bridged && bridged.ok === true && !!bridged.echo && bridged.echo.t === 1, bridged);
  check("the Firefox bridge still returns a promise for awaited calls",
    await ff.permissions.contains({ permissions: ["browsingData"] }) === true, "contains");
  delete globalThis.browser;
  globalThis.chrome = savedChrome;
}

console.log(failed ? `\n${failed} failure(s)` : "\nall checks passed");
process.exit(failed ? 1 : 0);
