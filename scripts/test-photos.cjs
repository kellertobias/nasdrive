// Optional browser smoke test. Launched by test-ios.py against its disposable server.
const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");
async function run() {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const url = process.env.DRIVE_URL;
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
    const errors = [];
    page.setDefaultTimeout(7500);
    page.on("pageerror", (error) => errors.push(String(error)));
    await page
      .context()
      .addCookies([
        {
          url,
          name: "nasfiles.sid",
          value: process.env.DRIVE_COOKIE.split("=").slice(1).join("="),
        },
      ]);
    await page.route("**/*", (route) =>
      route
        .request()
        .url()
        .startsWith(url + "/")
        ? route.continue()
        : route.abort(),
    );
    await page.goto(url + "/photos");
    const button = (name) => page.getByRole("button", { name, exact: true });
    const modal = page.getByRole("dialog");
    await button("New album").click();
    await modal.getByRole("textbox").fill("Weekend");
    await button("Save").click();
    await page.getByRole("heading", { name: "Weekend" }).waitFor();
    await page
      .locator("input[type=file]")
      .setInputFiles("ios/App/Assets.xcassets/AppIcon.appiconset/Icon.png");
    await page.getByText(/already in the library/).waitFor();
    const tile = page.locator(".photos-tile");
    await tile.waitFor();
    await page.waitForFunction(
      () => document.querySelector(".photos-tile img")?.naturalWidth > 0,
    );
    await tile.click();
    await button("Set cover").click();
    await button("Edit tags").click();
    await page
      .getByRole("textbox", { name: "Edit tags" })
      .fill("holiday, family");
    await page
      .locator(".photos-modal")
      .getByRole("button", { name: "Save" })
      .click();
    await page
      .locator(".photos-viewer")
      .getByText(/holiday, family/)
      .waitFor();
    await button("Close").click();
    await button("Rename album").click();
    await modal.getByRole("textbox").fill("Summer");
    await button("Save").click();
    await page.getByRole("heading", { name: "Summer" }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("searchbox", { name: "Search photos" }).fill("family");
    await tile.waitFor();
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    if (process.env.DRIVE_SCREENSHOT)
      await page.screenshot({ path: process.env.DRIVE_SCREENSHOT });
    await button("Delete album").click();
    await modal.getByRole("button", { name: "Delete album" }).click();
    await page.getByRole("heading", { name: "All photos" }).waitFor();
    await tile.waitFor();
    assert.deepEqual(errors, []);
    console.log("Web Photos album lifecycle passed");
  } finally {
    await browser.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
