import { chromium } from "./pw.mjs";

const browser = await chromium.launch({ channel: "msedge", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
  await page.goto("http://127.0.0.1:8765/lifecycle");
  await page.locator("#run").click();
  await page.waitForFunction(() => Array.isArray(window.results));
  console.log(await page.locator("#output").innerText());
  const passed = await page.evaluate(
    () => window.results.length > 0 && window.results.every((check) => check.pass),
  );
  if (!passed) process.exitCode = 1;

  for (const route of ["/pending-play", "/pending-play?toolbar=visible"]) {
    await page.goto("http://127.0.0.1:8765" + route);
    await page.locator("#run").click();
    await page.waitForFunction(() => typeof window.result?.pass === "boolean");
    console.log(`\n${route}\n${await page.locator("#result").innerText()}`);
    if (!(await page.evaluate(() => window.result.pass))) process.exitCode = 1;
  }
} finally {
  await browser.close();
}
