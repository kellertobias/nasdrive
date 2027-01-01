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
    await page.context().addCookies([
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
    await page.goto(url + "/profile");
    await page.getByLabel("Upload device").fill("Test browser");
    await page.getByLabel("Library mode").selectOption("shared");
    await page.getByLabel("Pictures share").selectOption("Photos");
    await page.getByRole("button",{name:"Apply to server"}).click();
    await page.getByRole("button",{name:"Apply to server"}).waitFor({state:"detached"});
    if(process.env.DRIVE_SCREENSHOT)await page.screenshot({path:process.env.DRIVE_SCREENSHOT+".settings.png"});
    const button = (name) => page.getByRole("button", { name, exact: true });
    const modal = page.getByRole("dialog");
    const more = () => button("More actions").click();
    const checkGalleryHeight = async () => {
      const first = await page.locator(".photos-grid article").first().boundingBox();
      const { width, height } = page.viewportSize();
      assert.ok(first && first.y > 0 && first.y <= height * 0.25, JSON.stringify({ width, height, first }));
      assert.ok(await page.locator(".photos-layout main").evaluate(el => el.scrollWidth <= el.clientWidth));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.ok(await button("More actions").locator("svg").isVisible());
      assert.ok(await button("Filter by type").isVisible());
      console.log("First tile at " + first.y + "px on " + width + "x" + height);
    };
    const gallery = page.locator(".photos-layout main");
    const library = url + "/api/photos/Photos";
    const original = (await (await page.request.get(library)).json()).photos[0];
    const change = async (action, path) => {
      const result = await page.request.post(library, {
        headers: { "X-NasFiles-Request": "1" },
        data: { action, path },
      });
      assert.equal(result.status(), 204);
    };
    // Empty and populated drop targets, using a real file and the disposable server.
    await change("trash", original.path);
    await page.goto(url + "/photos");
    await page.getByText("Start your library").waitFor();
    assert.ok(await button("Import").evaluate((el) => el.classList.contains("primary")));
    const shot = "Screenshot 2026-03-24 at 12.30.00.png";
    const drop = async (size = 32, target = gallery) => {
      const transfer = await page.evaluateHandle(async ({name,size}) => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = size;
        const blob = await new Promise((resolve) => canvas.toBlob(resolve));
        const dt = new DataTransfer();
        dt.items.add(new File([blob], name, { type: "image/png" }));
        return dt;
      }, { name: shot, size });
      await target.dispatchEvent("dragover", { dataTransfer: transfer });
      if (target === gallery) await page.getByText("Drop to import into Pictures").waitFor();
      else await target.locator(".picture-upload-area[data-drag=true]").waitFor();
      const [response] = await Promise.all([
        page.waitForResponse((r) => r.url().startsWith(library + "/import?")),
        target.dispatchEvent("drop", { dataTransfer: transfer }),
      ]);
      await transfer.dispose();
      assert.ok(response.ok());
      await button("Import").waitFor();
      await page.locator(".photos-layout main:not(.drag)").waitFor();
      return response.json();
    };
    const uploaded = await drop();
    assert.equal(uploaded.duplicate, false);
    await button("Open " + shot).waitFor();
    assert.ok(await button("Import").evaluate((el) => !el.classList.contains("primary")));
    assert.equal(await button("From share").count(), 0);
    await button("Import").click();
    await modal.getByText("Drop files here").waitFor();
    if (process.env.DRIVE_SCREENSHOT)
      await page.screenshot({path:process.env.DRIVE_SCREENSHOT+".import.png"});
    assert.equal((await drop(32, modal)).duplicate, true);
    await modal.waitFor({state:"hidden"});
    await page.getByText(/1 already in the library/).waitFor();
    const filter = button("Filter by type");
    const types = page.getByRole("group", { name: "Picture types" });
    const screenshots = types.getByRole("checkbox", { name: "Screenshots" });
    await filter.click();
    await screenshots.uncheck();
    await page.getByText("No matching photos").waitFor();
    await button("Save as default").click();
    await button("Default saved").waitFor();
    if (process.env.DRIVE_SCREENSHOT)
      await page.screenshot({path:process.env.DRIVE_SCREENSHOT+".filter.png"});
    await page.keyboard.press("Escape");
    await types.waitFor({state:"hidden"});
    await page.reload();
    await page.getByText("No matching photos").waitFor();
    await filter.click();
    assert.equal(await screenshots.isChecked(), false);
    await button("All types").click();
    await button("Open " + shot).waitFor();
    await button("Use default").click();
    await page.getByText("No matching photos").waitFor();
    await page.keyboard.press("Escape");
    await change("forget", uploaded.path);
    await page.reload();
    await page.getByText("Start your library").waitFor();
    const filteredUpload = await drop(33);
    assert.equal(filteredUpload.duplicate, false);
    await button("Show all types").click();
    await button("Open " + shot).waitFor();
    await filter.click();
    assert.equal(await screenshots.isChecked(), true);
    await button("Save as default").click();
    await button("Default saved").waitFor();
    await page.getByRole("heading",{name:"Pictures",exact:true}).click();
    await types.waitFor({state:"hidden"});
    await change("forget", filteredUpload.path);
    await change("restore", original.path);
    await page.reload();
    await page.locator(".photos-tile").waitFor();
    console.log("Drop import and saved picture filters passed");
    await page.getByText("Personal", { exact: true }).first().waitFor();
    assert.ok(
      await page
        .locator("nav[aria-label='Folder tree']")
        .first()
        .evaluate(
          (n) =>
            n.innerText.indexOf("Personal") < n.innerText.indexOf("Pictures"),
        ),
    );
    await button("Import").click();
    await button("Import from share").click();
    await modal.getByRole("button",{name:"2024",exact:true}).click();
    await modal.getByRole("button",{name:"Show folder in Pictures without copying"}).click();
    await modal.getByText("Saved folders", { exact: true }).waitFor();
    await button("Cancel").click();
    await button("Import").click();
    await button("Import from share").click();
    await modal.getByText("Saved folders", { exact: true }).waitFor();
    await button("Cancel").click();
    await more();
    await button("Select all").click();
    await page.getByText("1 selected").waitFor();
    await button("Clear").click();
    await button("New album").click();
    await modal.getByRole("textbox").fill("Weekend");
    await button("Save").click();
    await page.getByRole("heading", { name: "Weekend" }).waitFor();
    await button("Import").click();
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      modal.getByText("Drop files here").click(),
    ]);
    await chooser.setFiles("ios/App/Assets.xcassets/AppIcon.appiconset/Icon.png");
    await page.getByText(/already in the library/).waitFor();
    const tile = page.locator(".photos-tile");
    await tile.waitFor();
    await page.waitForFunction(
      () => document.querySelector(".photos-tile img")?.naturalWidth > 0,
    );
    const nav = page.locator(".pictures-nav").first();
    await nav.getByRole("link",{name:"Albums",exact:true}).click();
    await gallery.locator(".album-grid").getByText("Weekend").waitFor();
    assert.equal(await nav.getByText("Weekend").count(), 0);
    assert.equal(await page.locator("aside").getByText("Tags",{exact:true}).count(), 0);
    await button("Toggle Albums").click();
    await nav.getByText("Weekend").click();
    await gallery.getByRole("heading",{name:"Weekend"}).waitFor();
    await page.reload();
    await gallery.getByRole("heading",{name:"Weekend"}).waitFor();
    await button("Toggle Albums").click();
    await button("Filter by type").click();
    await screenshots.uncheck();
    if (process.env.DRIVE_SCREENSHOT)
      await page.screenshot({path:process.env.DRIVE_SCREENSHOT+".save.png"});
    await button("Only RAW").click();
    await page.getByText("No matching photos").waitFor();
    assert.equal(await tile.count(),0);
    await screenshots.check();
    assert.equal(await types.locator("input:checked").count(),2);
    await button("All types").click();
    await tile.waitFor();
    await filter.click();
    await more();
    await button("Share album").click();
    const [post]=await Promise.all([page.waitForResponse(r=>r.request().method()==="POST"&&r.url().endsWith("/api/shares")),button("Create Link").click()]);
    assert.ok(post.ok());
    assert.equal(post.request().postDataJSON().album,true);
    await button("Close").click();
    assert.equal(await page.getByLabel("Upload device").count(),0);
    await tile.dblclick();
    await page.waitForFunction(
      () => document.querySelector(".picture-canvas img")?.naturalWidth > 0,
    );
    if (process.env.DRIVE_SCREENSHOT)
      await page.screenshot({
        path: process.env.DRIVE_SCREENSHOT + ".viewer.png",
      });
    await button("Share").click();
    const [postFile]=await Promise.all([page.waitForResponse(r=>r.request().method()==="POST"&&r.url().endsWith("/api/shares")),button("Create Link").click()]);
    assert.ok(postFile.ok());
    assert.equal(postFile.request().postDataJSON().album,false);
    await button("Close").last().click();
    await button("Zoom in").click();
    await button("125%").click();
    await button("Rotate").click();
    await button("Crop").click();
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
    await more();
    await button("Rename album").click();
    await modal.getByRole("textbox").fill("Summer");
    await button("Save").click();
    await page.getByRole("heading", { name: "Summer" }).waitFor();
    for (const [width, height] of [[1280,800],[1024,768],[768,1024],[320,568],[390,844]]) {
      await page.setViewportSize({ width, height });
      await checkGalleryHeight();
    }
    await filter.click();
    const rect = await modal.boundingBox();
    assert.ok(rect && rect.x >= 0 && rect.x + rect.width <= 390 && rect.y + rect.height <= 844);
    if(process.env.DRIVE_SCREENSHOT)
      await page.screenshot({path:process.env.DRIVE_SCREENSHOT+".mobile-filter.png"});
    await page.keyboard.press("Escape");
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
    await more();
    await button("Delete album").click();
    await modal.getByRole("button", { name: "Delete album" }).click();
    await page.getByRole("heading", { name: "Pictures" }).waitFor();
    await tile.waitFor();
    await checkGalleryHeight();
    await page.getByLabel("Switch Pictures view").selectOption("albums");
    await page.getByRole("heading", { name: "Albums" }).waitFor();
    await page.getByLabel("Switch Pictures view").selectOption("pictures");
    await tile.waitFor();
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByRole("link", { name: "Albums", exact: true }).click();
    await page.getByRole("heading", { name: "Albums" }).waitFor();
    await page.getByRole("link", { name: "Pictures", exact: true }).click();
    await tile.dblclick();
    await button("Move to Recently deleted").click();
    await page
      .locator(".photos-modal")
      .getByRole("button", { name: "Move to Recently deleted" })
      .click();
    await page.getByRole("link", { name: "Recently deleted" }).click();
    await tile.dblclick();
    await button("Restore").click();
    await page.getByRole("link", { name: "Pictures", exact: true }).click();
    await tile.waitFor();
    await checkGalleryHeight();
    if (process.env.DRIVE_SCREENSHOT)
      await page.screenshot({
        path: process.env.DRIVE_SCREENSHOT + ".desktop.png",
      });
    if (process.env.DRIVE_GROUP_FILE) {
      await page
        .locator("input[type=file]")
        .setInputFiles(process.env.DRIVE_GROUP_FILE);
      await button("Open faces.jpg").waitFor();
      const navigate = async (name) =>
        page.getByRole("link", { name, exact: true }).click();
      await navigate("Map");
      await page.locator(".picture-map canvas").waitFor();
      await page.locator(".city-label").first().waitFor();
      if (process.env.DRIVE_SCREENSHOT)
        await page.screenshot({
          path: process.env.DRIVE_SCREENSHOT + ".map.png",
        });
      await button("Toggle Map").click();
      const cityLink = nav.getByRole("group",{name:"Cities"}).getByRole("link").first();
      const city = await cityLink.getAttribute("title");
      assert.ok(city && city !== "Other locations");
      await cityLink.click();
      await gallery.getByRole("heading",{name:city,exact:true}).waitFor();
      await page.locator(".picture-map canvas").waitFor();
      await button("Open faces.jpg").waitFor();
      await button("All locations").click();
      await navigate("People");
      await page.locator(".people-grid button").first().waitFor();
      await button("Toggle People").click();
      await nav.getByRole("group",{name:"People"}).getByRole("link").first().click();
      await more();
      await button("Name person").click();
      await modal.getByRole("textbox").fill("Family");
      await button("Save").click();
      await page.getByRole("heading", { name: "Family" }).waitFor();
      await more();
      await page.getByLabel("Merge with").selectOption({ index: 1 });
      await button("Merge people").click();
      await button("All people").click();
      await page.waitForFunction(
        () => document.querySelectorAll(".people-grid button").length === 1,
      );
      await button("Toggle Albums").click();
      if (process.env.DRIVE_SCREENSHOT)
        await page.screenshot({path:process.env.DRIVE_SCREENSHOT+".nav.png"});
      await navigate("Pictures");
      await button("Open faces.jpg").dblclick();
      await page.locator(".picture-map.mini canvas").waitFor();
      await page.waitForFunction(
        () => document.querySelector(".picture-canvas img")?.naturalWidth > 0,
      );
      if (process.env.DRIVE_SCREENSHOT)
        await page.screenshot({
          path: process.env.DRIVE_SCREENSHOT + ".face.png",
        });
      await button("Rotate").click();
      await button("Crop").click();
      const bounds = await page.locator(".picture-canvas img").boundingBox();
      await page.mouse.move(bounds.x + 5, bounds.y + 5);
      await page.mouse.down();
      await page.mouse.move(
        bounds.x + bounds.width * 0.9,
        bounds.y + bounds.height * 0.8,
        { steps: 5 },
      );
      await page.mouse.up();
      await button("Save copy").click();
      await button("Open faces-edited.png").waitFor({ state: "attached" });
      await button("Close").click();
      await button("Open faces.jpg").waitFor();
    }
    if (process.env.DRIVE_VIDEO_FILE) {
      await button("New album").click();
      await modal.getByRole("textbox").fill("Mixed media");
      await button("Save").click();
      await page.getByRole("heading", { name: "Mixed media" }).waitFor();
      await page
        .locator("input[type=file]")
        .setInputFiles([
          process.env.DRIVE_VIDEO_FILE,
          "ios/App/Assets.xcassets/AppIcon.appiconset/Icon.png",
        ]);
      await button("Open test.mp4").waitFor();
      assert.equal(await tile.count(), 2);
      await button("Open test.mp4").dblclick();
      await page.locator(".picture-viewport video[controls]").waitFor();
      await button("Close").click();
      await page.getByRole("link", { name: "Pictures", exact: true }).click();
    }
    // A large synthetic catalogue isolates scrolling from import/decoder timing.
    await page.route("**/api/photos/Photos", (route) =>
      route.fulfill({
        json: {
          albums: [],
          deleted: [],
          photos: Array.from({ length: 360 }, (_, i) => ({
            path:
              "2025/" +
              String(12 - Math.floor(i / 30)).padStart(2, "0") +
              "/01/" +
              i +
              ".jpg",
            name: "Image " + i,
            tags: "",
            captured: "",
            favorite: false,
            faces: [],
            exif: {},
            checksum: String(i),
          })),
        },
      }),
    );
    await page.route("**/thumbnail?*", (route) =>
      route.fulfill({
        path: "ios/App/Assets.xcassets/AppIcon.appiconset/Icon.png",
      }),
    );
    await page.goto(url + "/photos");
    await page.reload();
    await page.locator(".photos-grid").first().waitFor();
    assert.equal(await tile.count(), 120);
    const main = page.locator(".photos-layout main");
    for (const count of [240, 360]) {
      await main.evaluate((el) => (el.scrollTop = el.scrollHeight));
      await page.locator(".scroll-date").waitFor({ state: "visible" });
      await page.waitForFunction(
        (n) => document.querySelectorAll(".photos-tile").length === n,
        count,
      );
    }
    assert.equal(await page.locator("section[data-month]").count(), 12);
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
