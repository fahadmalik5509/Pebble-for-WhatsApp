// Run one end-to-end performance pass against a served extension build.
// Run: node dev/bench/run.mjs --ext <dir> --label <name> --out <json> [--shot <png>]
import { chromium } from "../wa-e2e/pw.mjs";
import { spawn } from "node:child_process";
import net from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import fs from "node:fs";
import path from "node:path";

const arg = (name) => {
  const at = process.argv.indexOf(`--${name}`);
  return at > -1 ? process.argv[at + 1] : undefined;
};
const ext = path.resolve(arg("ext"));
const label = arg("label") ?? "build";
const out = arg("out") ?? `bench-${label}.json`;
const shot = arg("shot");
const off = process.argv.includes("--off");

// Ask the OS for a free port, then hand it to the server.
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
  [
    path.join(import.meta.dirname, "serve.mjs"),
    "--port",
    String(port),
    "--ext",
    ext,
    ...(off ? ["--off"] : []),
  ],
  { stdio: "ignore" },
);
await sleep(700);

const browser = await chromium.launch({ channel: "msedge", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "load" });
  await sleep(1000); // let the content script settle

  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const metrics = async () =>
    Object.fromEntries(
      (await cdp.send("Performance.getMetrics")).metrics
        .filter((m) =>
          ["ScriptDuration", "RecalcStyleDuration", "LayoutDuration", "TaskDuration"].includes(m.name),
        )
        .map((m) => [m.name, m.value]),
    );
  // CDP returns durations in seconds. Report and store milliseconds.
  const delta = (a, b) =>
    Object.fromEntries(
      Object.keys(a).map((k) => [k, +((b[k] - a[k]) * 1000).toFixed(3)]),
    );

  const settle = () => sleep(400);
  const results = {};

  // Idle: no input at all. The content script should be doing nothing.
  await settle();
  let before = await metrics();
  await sleep(2000);
  results.idle = delta(before, await metrics());

  // Hover: continuous pointer travel across blurred chat rows and messages.
  const wiggle = async () => {
    for (let y = 120; y < 820; y += 90) {
      await page.mouse.move(40, y, { steps: 24 });
      await page.mouse.move(1000, y + 45, { steps: 24 });
    }
  };
  await page.mouse.move(40, 120);
  await wiggle(); // warm-up pass (JIT, style caches)
  await settle();
  before = await metrics();
  await wiggle();
  await wiggle();
  results.hover = delta(before, await metrics());

  // Reveal: rest on one blurred row so the reveal transition and hover state run.
  await page.mouse.move(170, 140, { steps: 12 });
  await settle();
  before = await metrics();
  for (let n = 0; n < 4; n++) {
    await page.mouse.move(168, 142, { steps: 6 });
    await sleep(150);
    await page.mouse.move(172, 146, { steps: 6 });
    await sleep(150);
  }
  results.reveal = delta(before, await metrics());

  // Scroll: wheel down and up through the list.
  await settle();
  before = await metrics();
  for (let n = 0; n < 6; n++) {
    await page.mouse.wheel(0, 900);
    await sleep(60);
    await page.mouse.wheel(0, -900);
    await sleep(60);
  }
  results.scroll = delta(before, await metrics());

  // Visual proof: settle on a blurred row and capture the pixels.
  await page.mouse.move(170, 140, { steps: 12 });
  await settle();
  if (shot) await page.screenshot({ path: shot, fullPage: false });

  fs.writeFileSync(out, JSON.stringify({ label, ext, ...results }, null, 2));
  console.log(`${label}:`);
  for (const [scenario, d] of Object.entries(results))
    console.log(
      `  ${scenario.padEnd(7)} script=${d.ScriptDuration}ms style=${d.RecalcStyleDuration}ms layout=${d.LayoutDuration}ms task=${d.TaskDuration}ms`,
    );
} finally {
  await browser.close();
  server.kill();
}
