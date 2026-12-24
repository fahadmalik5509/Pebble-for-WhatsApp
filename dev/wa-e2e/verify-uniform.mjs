// Verifies the single shared blur strength across live WhatsApp surfaces and
// both extension pages. Requires the instrumented browser from browser.mjs.
import assert from "node:assert/strict";
import { connect, EXT_ID, openChat, setPrefs, shot } from "./lib.mjs";

const chat = process.env.PEBBLE_WA_CHAT?.trim();
if (!chat) throw new Error("Set PEBBLE_WA_CHAT to the test chat name.");
const { context, page } = await connect();
await page.emulateMedia({ reducedMotion: "reduce" });
await page.evaluate(() =>
  document.documentElement.style.setProperty("--wab-duration", "0s"),
);
const leaves = [
  "messages_text", "previews", "messages_out", "messages_senders", "messages_cards",
  "messages_reply", "messages_status", "media_photos", "media_videos",
  "media_stickers", "media_voice", "media_maps", "media_viewer",
  "media_status", "links_previews", "links_inline", "links_gallery",
  "docs_chat", "docs_gallery", "input_chat", "input_search", "names_list",
  "names_header", "names_info", "pics_list", "pics_header", "pics_info",
];
const base = {
  on: true,
  level: "medium",
  features: Object.fromEntries(["messages", "media", "previews", "links", "docs", "input", "names", "pics"].map((id) => [id, true])),
  subs: Object.fromEntries(leaves.map((id) => [id, true])),
  idleTimeoutSec: 0,
  autoHideSec: 0,
  interactionMode: "hover",
  revealDelayMode: "instant",
  pebbleEnabled: false,
  pauseVideoOnBlur: false,
};
const chatRows = '#pane-side [data-testid="cell-frame-container"]:not(:has([data-testid="message-yourself-row"]))';
const message = '#main [data-testid="msg-container"]';
const surfaces = {
  preview: ["previews", `${chatRows} [data-testid="cell-frame-secondary"] > :first-child:not([role="gridcell"])`, "message"],
  name: ["names_list", `${chatRows} [data-testid="cell-frame-title"]`, "message"],
  message: ["messages_text", `${message} :is([data-testid~="selectable-text"], span.selectable-text)`, "preview"],
  photo: ["media_photos", `${message} [data-testid~="image-thumb"] img`, "preview"],
  doc: ["docs_chat", `${message} [data-testid*="document"]`, "preview"],
  link: ["links_inline", `${message} a[href]`, "preview"],
  avatar: ["pics_list", `${chatRows} :is(img[alt]:not([data-testid]):not([data-plain-text]):not([class*="emoji"]), svg:has(image), svg:has(foreignObject))`, "message"],
};
const sample = (name) => page.locator(`:is(${surfaces[name][1]}):visible`).first();
async function expectBlur(name, px, phase) {
  const target = await sample(name).elementHandle({ timeout: 5000 }).catch((cause) => {
    throw new Error(`Required live sample is missing: ${name}`, { cause });
  });
  try {
    await page.waitForFunction(({ target, px }) => {
      if (!target.isConnected) return false;
      let blur = 0;
      for (let node = target; node; node = node.parentElement) {
        const match = /blur\(([\d.]+)px\)/.exec(getComputedStyle(node).filter);
        if (match) blur = Math.max(blur, Number(match[1]));
      }
      return blur === px;
    }, { target, px }, { timeout: 5000 });
  } catch (cause) {
    throw new Error(`${phase}: ${name} did not reach ${px}px of blur`, { cause });
  } finally {
    await target.dispose();
  }
}

await setPrefs(context, base);
await page.bringToFront();
await page.waitForTimeout(500);
await page.evaluate(() => document.querySelector('button[aria-label="Chats"]')?.click());
await page.waitForTimeout(400);
await openChat(page, chat);
await page.waitForTimeout(900);
await page.mouse.move(6, 4);
await page.waitForTimeout(300);

try {
  for (const [level, px] of [["low", 4], ["medium", 8], ["high", 16]]) {
    await setPrefs(context, { level });
    for (const name of Object.keys(surfaces)) await expectBlur(name, px, level);
    const root = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--wab-blur").trim(),
    );
    assert.equal(root, `${px}px`);
    console.log(`PASS all live samples at ${level} strength`);
  }

  for (const [name, [leaf, , peer]] of Object.entries(surfaces)) {
    // Isolate the switches so, for example, message-text blur can't mask a
    // broken inline-link switch. The peer uses a separate reveal owner.
    const enabled = new Set([leaf, surfaces[peer][0], "messages_out"]);
    await setPrefs(context, {
      level: "medium",
      toggles: Object.fromEntries(leaves.map((id) => [id, enabled.has(id)])),
    });
    await expectBlur(name, 8, "switch on");
    await setPrefs(context, { toggles: { [leaf]: false } });
    await expectBlur(name, 0, "switch off");
    await expectBlur(peer, 8, "unrelated switch");
    await setPrefs(context, { toggles: { [leaf]: true } });
    await expectBlur(name, 8, "switch back on");
    await sample(name).hover({ timeout: 5000 });
    await expectBlur(name, 0, "stationary hover");
    await expectBlur(peer, 8, "unrelated hover target");
    await page.mouse.move(6, 4);
    await expectBlur(name, 8, "pointer left");
    console.log(`PASS ${name}: switch, hover isolation, and re-blur`);
  }
} finally {
  await setPrefs(context, base);
}

// The popup offers one shared strength with three choices, never per surface.
// Pixel values appear only on those three strength choices.
await page.waitForTimeout(800);
const popup = await context.newPage();
await popup.setViewportSize({ width: 420, height: 700 });
await popup.goto(`chrome-extension://${EXT_ID}/popup/popup.html`);
await popup.waitForTimeout(1000);
const popupState = await popup.evaluate(() => ({
  level: document.querySelector('#levelMount [aria-checked="true"]')?.getAttribute("aria-label"),
  levels: document.querySelectorAll('#levelMount [role="radio"]').length,
  captions: [...document.querySelectorAll(".acc-cap")].map((el) => el.textContent.trim()),
  ranges: document.querySelectorAll('input[type="range"]').length,
  pxOutsideLevels: [...document.querySelectorAll(".card")].some((el) =>
    /\b\d+\s*px\b/i.test(el.innerText),
  ),
  hasRules: /Custom rules/i.test(document.body.innerText),
  hasPreview: /Preview cover/i.test(document.body.innerText),
}));
console.log("POPUP", JSON.stringify(popupState));
assert.ok(popupState.level?.startsWith("Medium"));
assert.equal(popupState.levels, 3);
assert.ok(popupState.captions.every((text) => !text.includes("px")));
assert.equal(popupState.pxOutsideLevels, false);
assert.equal(popupState.hasRules, false);
assert.equal(popupState.hasPreview, false);
assert.equal(popupState.ranges, 1);
await shot(popup, "popup-uniform");

const coverTab = await context.newPage();
await coverTab.setViewportSize({ width: 420, height: 700 });
await coverTab.goto(`chrome-extension://${EXT_ID}/popup/popup.html#cover`);
await coverTab.waitForFunction(() => PebbleStore.ready);
const coverPane = coverTab.locator("#pane-cover");
assert.equal(await coverPane.isVisible(), true);
assert.equal(await coverPane.locator("#idleMount, #onLoadMount").count(), 2);
assert.equal(await coverPane.locator('#levelMount, input[type="range"]').count(), 0);
await shot(coverTab, "options-uniform");

// Every cover path uses the same shared value.
const backdrop = () => page.evaluate(() => ({
  before: getComputedStyle(document.documentElement, "::before").backdropFilter,
  after: getComputedStyle(document.documentElement, "::after").backdropFilter,
}));
await coverTab.evaluate(() => chrome.runtime.sendMessage({ type: "WAB_PANIC_ENGAGE" }));
await page.bringToFront();
await page.waitForTimeout(500);
const panic = await backdrop();
console.log("PANIC", JSON.stringify(panic));
assert.equal(panic.before, "blur(8px)");
await coverTab.evaluate(() => chrome.runtime.sendMessage({ type: "WAB_PANIC_RELEASE" }));
await page.waitForTimeout(400);

await setPrefs(context, { idleTimeoutSec: 1 });
await page.bringToFront();
await page.waitForTimeout(1500);
const idle = await backdrop();
console.log("IDLE", JSON.stringify(idle));
assert.equal(idle.before, "blur(8px)");
await page.mouse.move(12, 12);
await page.waitForTimeout(400);
const stillCovered = await backdrop();
console.log("IDLE STILL COVERED", JSON.stringify(stillCovered));
assert.equal(stillCovered.before, "blur(8px)");
await coverTab.evaluate(() => chrome.runtime.sendMessage({ type: "WAB_PANIC_RELEASE" }));
await page.waitForTimeout(400);
const cleared = await backdrop();
console.log("IDLE CLEARED", JSON.stringify(cleared));
assert.equal(cleared.before, "none");
await setPrefs(context, { idleTimeoutSec: 0, level: "medium" });
await page.waitForTimeout(300);

await popup.close();
await coverTab.close();
console.log("UNIFORM STRENGTH PASS");
process.exit(0);
