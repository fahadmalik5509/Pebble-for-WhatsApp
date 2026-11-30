// Dump the harness result and page errors verbatim.
import { chromium } from "../wa-e2e/pw.mjs";
const browser = await chromium.launch({ channel: "msedge", headless: true });
const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
page.on("pageerror", (e) => console.log("pageerror:", String(e).slice(0, 300)));
await page.goto("http://127.0.0.1:8765", { waitUntil: "load" });
await page.locator("#run").click();
await page.waitForFunction(
  () => /browser checks passed|Unexpected error/.test(document.querySelector("#result")?.textContent || ""),
  null,
  { timeout: 300000 },
);
const text = await page.locator("#result").innerText();
console.log(text.split("\n").filter((l) => /FAIL|Unexpected|error/i.test(l)).join("\n").slice(0, 2000));
await browser.close();
