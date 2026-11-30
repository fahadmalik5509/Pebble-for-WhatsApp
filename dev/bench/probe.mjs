// Probe the bench page: is blur active, are pointer events reaching handlers?
import { chromium } from "../wa-e2e/pw.mjs";
import { spawn } from "node:child_process";
import net from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import path from "node:path";

const ext = path.resolve(process.argv[2] ?? "../../extension");
const freePort = () =>
  new Promise((resolve) => {
    const probe = net.createServer();
    probe.listen(0, "127.0.0.1", () => {
      const port = probe.address().port;
      probe.close(() => resolve(port));
    });
  });
const port = await freePort();
const server = spawn(
  process.execPath,
  [path.join(import.meta.dirname, "serve.mjs"), "--port", String(port), "--ext", ext],
  { stdio: "ignore" },
);
await sleep(700);
const browser = await chromium.launch({ channel: "msedge", headless: true });
const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
page.on("pageerror", (e) => console.log("pageerror:", String(e).slice(0, 300)));
page.on("console", (m) => console.log("console:", m.text().slice(0, 200)));
await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "load" });
await sleep(1200);

console.log(
  await page.evaluate(() => ({
    htmlClass: document.documentElement.className,
    blurVar: document.documentElement.style.getPropertyValue("--wab-blur"),
    titleFilter: getComputedStyle(
      document.querySelector('[data-testid="cell-frame-title"]'),
    ).filter,
    previewFilter: getComputedStyle(
      document.querySelector('[data-testid="cell-frame-secondary"]'),
    ).filter,
    rows: document.querySelectorAll("#pane-side div[role=row]").length,
  })),
);

await page.evaluate(() => {
  window.__moves = 0;
  window.__gcs = 0;
  window.__gbcr = 0;
  document.addEventListener(
    "pointermove",
    () => {
      window.__moves++;
    },
    { capture: true, passive: true },
  );
  const ogcs = window.getComputedStyle;
  window.getComputedStyle = (...a) => {
    window.__gcs++;
    return ogcs(...a);
  };
  const obcr = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function (...a) {
    window.__gbcr++;
    return obcr.apply(this, a);
  };
});
for (let y = 120; y < 700; y += 80) {
  await page.mouse.move(40, y, { steps: 20 });
  await page.mouse.move(900, y + 40, { steps: 20 });
}
await sleep(300);
console.log(
  "reads:",
  await page.evaluate(() => ({ moves: window.__moves, gcs: window.__gcs, gbcr: window.__gbcr })),
);
console.log("pointermove events seen:", await page.evaluate(() => window.__moves));
const hoverProbe = await page.evaluate(() => {
  const title = document.querySelector('[data-testid="cell-frame-title"]');
  const style = getComputedStyle(title);
  return { filter: style.filter, hover: title.matches(":hover") };
});
console.log("title after wiggle:", hoverProbe);
await browser.close();
server.kill();
