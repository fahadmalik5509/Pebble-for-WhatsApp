import { chromium } from "./pw.mjs";

const browser = await chromium.launch({ channel: "msedge", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  // The fixtures run inside iframes. Wait for their scripts to load first.
  await page.goto("http://127.0.0.1:8765");
  await page.locator("#run").click();
  await page.waitForFunction(() => Array.isArray(window.results), null, {
    timeout: 300000,
  });
  console.log(await page.locator("#result").innerText());
  const passed = await page.evaluate(
    () => window.results.length > 0 && window.results.every((check) => check.pass),
  );
  if (!passed) process.exitCode = 1;
} finally {
  await browser.close();
}
