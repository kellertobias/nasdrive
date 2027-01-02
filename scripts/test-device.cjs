const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");
(async () => {
  const browser = await chromium.launch();
  try {
    const url = process.env.DRIVE_URL;
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.context().addCookies([{
      url, name: "nasfiles.sid", value: process.env.DRIVE_COOKIE.split("=").slice(1).join("="),
    }]);
    await page.goto(url + "/#device=" + process.env.DRIVE_CHALLENGE);
    const button = page.getByRole("button", { name: "Confirm device sign-in" });
    await button.waitFor({ timeout: 8000 });
    const style = await button.evaluate(el => {
      const css = getComputedStyle(el);
      return [css.backgroundColor, css.cursor, el.offsetHeight];
    });
    assert.notEqual(style[0], "rgba(0, 0, 0, 0)");
    assert.equal(style[1], "pointer");
    assert.ok(style[2] >= 40);
    console.log("Device approval button passed");
  } finally { await browser.close(); }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
