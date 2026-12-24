import { api } from "./lib/browser-api.js";
/**
 * Settings: the cookie decision, the permission it needs, and the one
 * destructive action — all deliberately away from the two buttons people click
 * a hundred times a day.
 *
 * The optional permission is asked for HERE, in this page, because this is the
 * document that received the user's click. chrome.permissions.request from the
 * service worker is silently declined — a worker never has a user gesture, so the
 * button looked broken. The worker is only told the outcome, afterwards.
 */

const $ = (id) => document.getElementById(id);
const send = (msg) => new Promise((resolve) => api.runtime.sendMessage(msg, resolve));

function say(text, tone = "") {
  const el = $("status");
  el.textContent = text;
  el.className = "status " + tone;
}

/** The keyboard shortcut the browser ACTUALLY assigned — never the one the
 *  manifest merely suggested. It can be empty (the suggestion collided with a
 *  browser shortcut and was not applied), and saying so is the honest answer. */
async function renderShortcut() {
  const el = $("shortcut");
  if (!el) return;
  let bound = "";
  try {
    const cmds = await api.commands.getAll();
    const c = (cmds || []).find((x) => x.name === "hard-refresh-tab");
    bound = (c && c.shortcut) || "";
  } catch (e) { /* older engine: fall back to the empty string */ }
  if (bound) {
    el.textContent = bound;
    el.className = "kbd";
  } else {
    el.textContent = "no key assigned — set one at vivaldi://extensions/shortcuts";
    el.className = "muted small";
  }
}

async function refresh() {
  const state = await send({ type: "state" });
  if (!state || !state.ok) { say("The background worker is not answering.", "bad"); return; }
  $("cookies").checked = !!state.alsoCookies;
  $("grant").hidden = !!state.granted;
  $("revoke").hidden = !state.granted;
  $("permission-note").textContent = state.granted
    ? "The clearing permission is granted. You can withdraw it at any time — reloading keeps working without it."
    : "Clearing needs the \u201cbrowsingData\u201d permission, which this extension does not have yet.";
  try { $("version").textContent = "v" + api.runtime.getManifest().version; } catch (e) { /* older engine */ }
  renderShortcut();
}

$("cookies").addEventListener("change", async () => {
  const on = $("cookies").checked;
  if (on && $("grant").hidden === false) {
    say("Grant the permission below first, then this setting takes effect.", "bad");
  }
  await send({ type: "set-setting", key: "alsoCookies", value: on });
  if (!on) say("Cache only — cookies will be left alone.");
  refresh();
});

$("grant").addEventListener("click", async () => {
  // This click is the user gesture Chrome requires for an optional permission.
  // It MUST happen here, in the page that received it: the same request issued
  // from the service worker is silently declined, which is how the button used
  // to look broken. Only the outcome is handed to the worker.
  let granted = false;
  try { granted = await api.permissions.request({ permissions: ["browsingData"] }); }
  catch (e) { granted = false; }
  if (granted) {
    await send({ type: "set-setting", key: "alsoCookies", value: true });
    say("Permission granted — cache and cookies will now be cleared on refresh.", "ok");
  } else {
    say("Permission declined. Reloading still works; clearing does not.", "bad");
  }
  refresh();
});

$("revoke").addEventListener("click", async () => {
  await api.permissions.remove({ permissions: ["browsingData"] });
  await send({ type: "set-setting", key: "alsoCookies", value: false });
  say("Permission withdrawn — this extension can no longer touch cookies or caches.", "ok");
  refresh();
});

$("wipe").addEventListener("click", () => {
  $("ask").hidden = true;
  $("confirm").hidden = false;
  $("yes").focus();
});
$("no").addEventListener("click", () => {
  $("confirm").hidden = true;
  $("ask").hidden = false;
  say("Cancelled — nothing was deleted.");
});
$("yes").addEventListener("click", async () => {
  $("yes").disabled = true;
  const r = await send({ type: "delete-all-cookies" });
  $("yes").disabled = false;
  $("confirm").hidden = true;
  $("ask").hidden = false;
  if (r && r.ok) say("All cookies, caches and site data deleted. You are signed out everywhere.", "ok");
  else if (r && r.reason === "permission") say("Grant the clearing permission first.", "bad");
  else say("Deleting failed.", "bad");
  refresh();
});

refresh();


/* The worker cannot see the toolbar theme — a Chrome service worker has no `window` and
   no matchMedia — so this page reports it, on load and whenever it changes. That is how
   the black ring reaches a light toolbar. */
function reportTheme() {
  let mq = null;
  try { mq = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)"); } catch (e) { return; }
  if (!mq) return;
  try {
    const sent = api.runtime.sendMessage({ type: "theme", dark: !!mq.matches });
    if (sent && typeof sent.catch === "function") sent.catch(() => { /* worker asleep */ });
  } catch (e) { /* worker asleep */ }
}
reportTheme();
try {
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  if (mq.addEventListener) mq.addEventListener("change", reportTheme);
  else if (mq.addListener) mq.addListener(reportTheme);
} catch (e) { /* no media query support */ }
