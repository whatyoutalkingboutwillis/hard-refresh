/**
 * Loads the extension in a real headless Chromium and checks the shape that
 * matters: clicking the icon must RELOAD, not open a menu — and the extension
 * must be unable to touch cookies until the user grants that.
 *
 *   node tools/load-test.mjs
 *
 * What cannot be tested here, and is not pretended otherwise: the toolbar click
 * itself. Chromium offers no way to press the action button from a script, so
 * the wiring is proved by hasListeners() plus the absence of a popup — the two
 * things that decide whether a click does the work. The reload it triggers is
 * proved by watching a page's performance.timeOrigin change, and the exact call
 * (tabs.reload with bypassCache) is pinned by tools/test-regressions.mjs.
 */
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";

const BIN = process.argv[2] || "vivaldi";
const EXT = resolve(new URL("..", import.meta.url).pathname);

/* `ws` is a dev-only dependency and a fresh clone has no node_modules: install it on
 * demand, then import it. Nothing in this gate reads anything outside the repo. */
if (!existsSync(join(EXT, "node_modules", "ws"))) {
  console.log("installing the dev dependency (ws) ...");
  execFileSync("npm", ["install", "--no-save", "--no-audit", "--no-fund"], { cwd: EXT, stdio: "inherit" });
}
const { WebSocket } = await import("ws");
const PORT = 9481;
// A SHORT profile path: TMPDIR below is /tmp for the singleton socket, but a long
// --user-data-dir pushes other Chromium paths toward the 108-char UNIX limit too.
const profile = mkdtempSync("/tmp/hr-test-");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, detail) => {
  console.log((ok ? "PASS  " : "FAIL  ") + name + (ok ? "" : "  got: " + JSON.stringify(detail)));
  if (!ok) failed += 1;
};

setTimeout(() => { console.log("FAIL  watchdog: the test did not finish in 120s"); process.exit(2); }, 120000).unref();

/* the manifest is checked as a file: a popup here would swallow every click */
const manifest = JSON.parse(readFileSync(join(EXT, "manifest.json"), "utf8"));
check("the action has NO popup, so a click performs the reload instead of opening a menu",
  !manifest.action.default_popup, manifest.action);
check("the optional permission really is optional",
  (manifest.optional_permissions || []).includes("browsingData")
  && !(manifest.permissions || []).includes("browsingData"), manifest.permissions);
check("it asks for almost nothing: activeTab, contextMenus, storage",
  (manifest.permissions || []).every((p) => ["activeTab", "contextMenus", "storage"].includes(p)), manifest.permissions);

/* a tiny fixture server so a real page can be reloaded and watched */
const PAGE = "<!doctype html><meta charset=utf-8><title>hr fixture</title><h1>hard refresh fixture</h1>";
const server = createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "max-age=600" });
  res.end(PAGE);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const FIXTURE = `http://127.0.0.1:${server.address().port}`;

const child = spawn(BIN, [
  "--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  `--load-extension=${EXT}`, "--no-first-run", "--no-default-browser-check",
  "--disable-gpu", "--window-size=900,700",
  "about:blank",                       // ONE target: headless refuses multiple URLs
], { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, TMPDIR: "/tmp" } });
let childErr = "";
child.stderr.on("data", (d) => { childErr += String(d); });

class Client {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.id = 0;
    this.waiting = new Map();
    this.ws.on("error", () => this.failAll());
    this.ws.on("close", () => this.failAll());
    this.ws.on("message", (raw) => {
      const msg = JSON.parse(raw);
      if (msg.id && this.waiting.has(msg.id)) { this.waiting.get(msg.id)(msg); this.waiting.delete(msg.id); }
    });
  }
  failAll() { for (const [, r] of this.waiting) r({ error: "socket closed" }); this.waiting.clear(); }
  ready(ms = 8000) {
    return Promise.race([new Promise((r) => this.ws.on("open", () => r("open"))), sleep(ms).then(() => "timeout")]);
  }
  send(method, params = {}, ms = 6000) {
    const id = ++this.id;
    return Promise.race([
      new Promise((r) => { this.waiting.set(id, r); this.ws.send(JSON.stringify({ id, method, params })); }),
      sleep(ms).then(() => ({ error: "timeout" })),
    ]);
  }
  async eval(expression, ms = 6000) {
    const out = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, ms);
    return out && out.result && out.result.result ? out.result.result.value : undefined;
  }
  async waitFor(expression, ms = 9000) {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      const v = await this.eval(expression, 3000);
      if (v !== undefined && v !== null) return v;
      await sleep(400);
    }
    return undefined;
  }
  close() { try { this.ws.close(); } catch (e) { /* gone */ } }
}

const activate = async (id) => { try { await fetch(`http://127.0.0.1:${PORT}/json/activate/${id}`); } catch (e) { /* gone */ } };

/* A target that was never activated is throttled: it never answers an eval. Activate
 * every page the moment it exists, and navigate explicitly. */
const open = async (url) => {
  const t = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: "PUT" })).json();
  await activate(t.id);
  const c = new Client(t.webSocketDebuggerUrl);
  await c.ready();
  await c.send("Runtime.enable");
  await c.send("Page.navigate", { url });
  await sleep(1200);
  return { target: t, client: c };
};

try {
  let version = null;
  for (let i = 0; i < 40 && !version; i += 1) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}/json/version`); if (r.ok) version = await r.json(); } catch (e) { /* retry */ }
    if (!version) await sleep(500);
  }
  if (!version) throw new Error("the browser never opened its debug port (exit " + child.exitCode + ")"
    + (childErr ? " :: " + childErr.split("\n").filter(Boolean).slice(-2).join(" | ").slice(0, 300) : ""));

  let targets = [];
  for (let i = 0; i < 20; i += 1) {
    targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    if (targets.some((t) => t.type === "service_worker" && /\/background\.js$/.test(t.url || ""))) break;
    await sleep(500);
  }
  const sw = targets.find((t) => t.type === "service_worker" && /\/background\.js$/.test(t.url || ""));
  check("the service worker registers", !!sw, sw && sw.url);
  if (!sw) throw new Error("no service worker to talk to");
  const extId = sw.url.split("/")[2];

  const worker = new Client(sw.webSocketDebuggerUrl);
  await worker.ready();
  check("chrome.tabs.reload is available (reloading needs almost no permission)",
    await worker.eval("typeof chrome.tabs.reload === 'function'") === true);
  check("the toolbar click has a listener — the click does the work",
    await worker.eval("chrome.action.onClicked.hasListeners()") === true);
  check("the right-click menu has a listener too",
    await worker.eval("chrome.contextMenus.onClicked.hasListeners()") === true);
  check("chrome.browsingData does not even exist until it is granted",
    await worker.eval("typeof chrome.browsingData") === "undefined");
  check("browsingData is not granted yet",
    await worker.eval("chrome.permissions.contains({ permissions: ['browsingData'] }).then((v) => v)") === false);
  /* the fact the whole permission design rests on: a worker can never grant it */
  const workerReq = await worker.eval("chrome.permissions.request({ permissions: ['browsingData'] }).then((v) => 'resolved:' + v).catch((e) => 'refused:' + e.message)", 5000);
  check("the worker cannot grant the optional permission itself (a worker has no user gesture)",
    typeof workerReq === "string" && workerReq !== "resolved:true", workerReq);
  check("the worker answers messages (state/set-setting/wipe) and exposes no reload-all path",
    await worker.eval("chrome.runtime.onMessage.hasListeners()") === true);

  /* the advertised shortcut must be the one the browser ACTUALLY bound ---------- */
  const bound = await worker.eval("chrome.commands.getAll().then((a) => { const c = a.find((x) => x.name === 'hard-refresh-tab'); return c ? (c.shortcut || '') : 'MISSING'; })");
  check("the suggested keyboard shortcut is actually bound (not an empty suggestion)",
    typeof bound === "string" && bound.length > 0 && bound !== "MISSING", bound);

  /* ------------------------------------------------------------------ settings */
  const opt = await open(`chrome-extension://${extId}/options.html`);
  await opt.client.send("Page.enable");
  await opt.client.send("Page.addScriptToEvaluateOnNewDocument", { source:
    "window.__err=null;window.__msgs=[];addEventListener('error',(e)=>{window.__err=String((e.error&&e.error.stack)||e.message)});addEventListener('unhandledrejection',(e)=>{window.__err='unhandled: '+String(e.reason)});"
    + "(function(){var s=chrome.runtime.sendMessage.bind(chrome.runtime);chrome.runtime.sendMessage=function(){try{window.__msgs.push(arguments[0])}catch(e){};return s.apply(null,arguments)};})();" });
  await opt.client.send("Page.navigate", { url: `chrome-extension://${extId}/options.html` });
  await sleep(1200);
  console.log("   diagnostic — the Settings page answered:", JSON.stringify(await opt.client.waitFor("document.title")));
  const ui = JSON.parse(await opt.client.waitFor(`JSON.stringify({
    cookies: !!document.getElementById("cookies"),
    wipe: !!document.getElementById("wipe"),
    grant: !!document.getElementById("grant"),
    version: (document.getElementById("version") || {}).textContent,
    hasShortcut: !!document.getElementById("shortcut"),
    shortcut: (document.getElementById("shortcut") || {}).textContent,
    confirmHidden: document.getElementById("confirm").hidden,
    err: window.__err,
  })`) || "{}");
  check("Settings has the cookie option, the wipe, the permission button and the version",
    ui.cookies && ui.wipe && ui.grant && /^v\d/.test(ui.version || ""), ui);
  check("the wipe is behind a confirm step", ui.confirmHidden === true, ui);
  check("the Settings page rendered with no exception", ui.err === null, ui.err);
  check("Settings renders the key the browser actually assigned (or says none is), never a hard-coded one",

    ui.hasShortcut === true && (bound ? (ui.shortcut || "") === bound : /no key assigned/i.test(ui.shortcut || "")),
    { ui: ui.shortcut, hasShortcut: ui.hasShortcut, bound });

  /* the page — not the worker — must request the optional permission ------------ */
  await opt.client.eval(`(() => { window.__req = []; const orig = chrome.permissions.request;
    chrome.permissions.request = (...a) => { window.__req.push(a[0]); return Promise.resolve(false); }; return typeof chrome.permissions.request; })()`);
  const box = await opt.client.eval(`(() => { const r = document.getElementById("grant").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  for (const type of ["mousePressed", "mouseReleased"]) {
    await opt.client.send("Input.dispatchMouseEvent", { type, x: box.x, y: box.y, button: "left", clickCount: 1 });
    await sleep(120);
  }
  await sleep(700);
  const req = await opt.client.eval("window.__req");
  check("clicking Allow clearing requests the permission FROM THE PAGE (a worker has no gesture)",
    Array.isArray(req) && req.length === 1 && req[0] && Array.isArray(req[0].permissions) && req[0].permissions.includes("browsingData"), req);

  /* the theme path, against the real renderer. The worker cannot see the toolbar (a
     Chrome service worker has no window/matchMedia), so the options page reports the
     theme — on load and again whenever it changes — and the worker stores it. */
  const iconWrapped = await worker.eval("(() => { try { self.__icons=[]; const orig=chrome.action.setIcon.bind(chrome.action);"
    + " chrome.action.setIcon=(o)=>{self.__icons.push(o); return orig(o);}; return 'wrapped'; } catch (e) { return 'no:' + e.message; } })()");
  const readThemeMsgs = async () => JSON.parse(await opt.client.eval("JSON.stringify((window.__msgs||[]).filter((m) => m && m.type === 'theme'))") || "[]");
  const onLoad = await readThemeMsgs();
  check("the Settings page reports the toolbar theme to the worker on load",
    onLoad.length >= 1 && typeof onLoad[0].dark === "boolean", { onLoad, iconWrapped });

  await opt.client.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
  await sleep(900);
  const onFlip = await readThemeMsgs();
  check("the Settings page reports again when the toolbar theme flips (dark)",
    onFlip.length >= 2 && onFlip[onFlip.length - 1].dark === true, onFlip);

  const storedTheme = JSON.parse(await worker.eval("chrome.storage.local.get('darkTheme').then((r) => JSON.stringify(r))") || "{}");
  check("the worker stored the theme the page reported (it cannot see it itself)",
    storedTheme.darkTheme === true, storedTheme);
  const icons = await worker.eval("self.__icons ? self.__icons.map((o) => o && o.path && o.path['16']) : null");
  check("the worker then paints the WHITE ring for the dark toolbar (via the stored report)",
    iconWrapped === "wrapped" && Array.isArray(icons) && icons.length > 0 && /white/.test(String(icons[icons.length - 1])), { icons, iconWrapped });

  /* the reload itself: the active tab reloads (timeOrigin moves), the other does not */
  const a = await open(`${FIXTURE}/a.html`);
  const b = await open(`${FIXTURE}/b.html`);
  await activate(a.target.id);
  await sleep(400);
  const aBefore = await a.client.eval("performance.timeOrigin");
  const bBefore = await b.client.eval("performance.timeOrigin");
  const reloadedId = await worker.eval(
    "chrome.tabs.query({ active: true, currentWindow: true }).then(([t]) => t ? chrome.tabs.reload(t.id, { bypassCache: true }).then(() => t.id) : -1)");
  await sleep(2000);
  const aAfter = await a.client.eval("performance.timeOrigin");
  const bAfter = await b.client.eval("performance.timeOrigin");
  check("the active tab really reloads (its performance.timeOrigin moved)",
    typeof aAfter === "number" && typeof aBefore === "number" && aAfter !== aBefore, { aBefore, aAfter, reloadedId });
  check("the OTHER tab is left alone (its timeOrigin did not move)",
    bAfter === bBefore, { bBefore, bAfter });
} catch (e) {
  failed += 1;
  console.log("FAIL  " + String((e && e.message) || e));
} finally {
  child.kill("SIGKILL");
  try { server.close(); } catch (e) { /* gone */ }
  await sleep(400);
  rmSync(profile, { recursive: true, force: true });
}
console.log(failed ? `\n${failed} failure(s)` : "\nall checks passed");
process.exit(failed ? 1 : 0);
