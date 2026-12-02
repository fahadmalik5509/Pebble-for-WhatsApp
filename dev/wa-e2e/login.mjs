// Pair a local Edge profile with WhatsApp Web and load the unpacked extension.
import path from "node:path";
import os from "node:os";

const phone = process.env.PEBBLE_WA_PHONE?.trim();
if (!/^\+[1-9]\d{1,14}$/.test(phone ?? "")) {
  throw new Error("Set PEBBLE_WA_PHONE to a phone number in international format.");
}

const { chromium } = await import("./pw.mjs");
const extension = path.resolve(import.meta.dirname, "../../extension");
const profile = path.join(os.tmpdir(), "pebble-wa-profile");
const context = await chromium.launchPersistentContext(profile, {
  channel: "msedge",
  headless: false,
  viewport: { width: 1600, height: 1000 },
  args: ["--enable-unsafe-extension-debugging", "--start-maximized"],
  ignoreDefaultArgs: ["--disable-extensions"],
});

try {
  const session = await context.browser().newBrowserCDPSession();
  const { id } = await session.send("Extensions.loadUnpacked", { path: extension });
  await session.detach();
  console.log("Extension ID", id);

  const page = context.pages()[0] || (await context.newPage());
  await page.goto("https://web.whatsapp.com/", { waitUntil: "domcontentloaded" });
  const chats = page.locator("#pane-side");
  const phoneLink = page
    .getByText(/log in with phone number|link with phone number/i)
    .first();
  await chats.or(phoneLink).first().waitFor({ timeout: 60000 });
  if (!(await chats.isVisible())) {
    await phoneLink.evaluate((element) => {
      const action = element.closest("button, a, [role=button], [role=link]");
      (action || element).click();
    });
    const input = page
      .locator(
        '[role="dialog"] input[type="tel"], [role="dialog"] input[inputmode="tel"], [role="dialog"] input, input[type="tel"], input[inputmode="tel"]',
      )
      .first();
    try {
      await input.fill(phone, { timeout: 20000 });
    } catch {
      throw new Error("Could not fill the WhatsApp phone number field.");
    }
    await page
      .getByRole("button", { name: /^next$|continue|link with phone number/i })
      .first()
      .click();
    const code = await page.waitForFunction(() => {
      const text = document.body.innerText;
      const parts =
        /\b([A-Z0-9]{4})[-\u2010-\u2015]([A-Z0-9]{4})\b/.exec(text) ??
        /^([A-Z0-9]{4}) ?([A-Z0-9]{4})$/m.exec(text);
      return parts && parts.slice(1).join("-");
    });
    console.log("Pairing code", await code.jsonValue());
    console.log("Waiting for phone confirmation (up to 10 minutes).");
    await chats.waitFor({ timeout: 600000 });
  }
  console.log("WhatsApp Web is signed in.");
} finally {
  await context.close();
}
