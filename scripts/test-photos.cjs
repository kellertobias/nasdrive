// Optional browser smoke test. Launched by test-ios.py against its disposable server.
const { chromium, webkit } = require("playwright-core");
const assert = require("node:assert/strict");
async function run() {
  const browser = await (process.env.DRIVE_WEBKIT ? webkit : chromium).launch();
  try {
    // Keep the synthetic catalogue requests visible to Playwright in WebKit.
    const page = await browser.newPage({
      serviceWorkers: process.env.DRIVE_WEBKIT ? "block" : "allow",
    });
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
    // Exercise Leaflet, CSP and the offline fallback without sending location
    // data to a provider or making automated requests to its public servers.
    let mapOffline = false;
    const tileRequests = [];
    await page.route("https://tile.openstreetmap.org/**", (route) => {
      tileRequests.push(route.request().url());
      if (mapOffline) return route.abort();
      return route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#e1ead7"/></svg>',
      });
    });
    await page.goto(url + "/profile");
    await page.locator(".image-types > summary").click();
    await page.getByLabel("Icon for Technical drawing").click();
    await page.getByRole("button", {name:"fileCode", exact:true}).click();
    await page.getByRole("button", {name:"Save image types"}).click();
    await page.waitForFunction(async () => {
      const settings = await (await fetch("/api/photos")).json();
      return settings.imageTypes?.find(t=>t.id==="drawing")?.icon==="fileCode";
    });
    await page.locator(".image-types > summary").click();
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
    const sidebarMetrics = () => page.locator(".folder-tree-scroll").first().evaluate(el => {
      const css = getComputedStyle(el);
      return [css.paddingTop,css.paddingRight,css.paddingBottom,css.paddingLeft,el.closest("aside").offsetWidth];
    });
    await page.goto(url + "/r/~/");
    await page.locator(".folder-tree-scroll .pictures-nav").first().waitFor();
    const filesSidebar = await sidebarMetrics();
    await page.goto(url + "/photos");
    await page.getByText("Start your library").waitFor();
    assert.deepEqual(await sidebarMetrics(),filesSidebar);
    assert.equal(await page.locator(".folder-tree-scroll").getByText("Photos",{exact:true}).count(),0);
    console.log("Matching sidebar padding, width and hidden Pictures share passed");
    const navigate = async (name) =>
      page.getByRole("link", { name, exact: true }).click();
    await navigate("Map");
    await page.getByText("No locations found").waitFor();
    await page.locator(".picture-map .leaflet-tile-loaded").first().waitFor();
    await page.getByRole("link", { name: "OpenStreetMap" }).waitFor();
    assert.ok(tileRequests.length > 0);
    assert.ok(tileRequests.every((u) => /^https:\/\/tile\.openstreetmap\.org\/\d+\/\d+\/\d+\.png$/.test(u)));
    await page.goto(url + "/profile");
    await page.getByLabel("Map detail").selectOption("local");
    const lastCount = tileRequests.length;
    await page.goto(url + "/photos#map");
    await page.locator(".picture-map .city-label").first().waitFor();
    assert.equal(tileRequests.length, lastCount);
    await page.goto(url + "/profile");
    await page.getByLabel("Map detail").selectOption("streets");
    await page.goto(url + "/photos");
    await page.getByText("Start your library").waitFor();
    console.log("Empty library street map, attribution and offline preference passed");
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
    const scan = modal.getByRole("button", { name: "Scan file system" });
    const [started] = await Promise.all([
      page.waitForResponse(r => r.url() === library + "/scan" && r.request().method() === "POST"),
      scan.click(),
    ]);
    assert.equal(started.status(), 202);
    await modal.getByText("No photos or videos found in _import.").waitFor();
    assert.ok(await scan.isEnabled());
    console.log("Manual file system scan and progress passed");
    await button("Close import").click();
    // Simulate a scan started on the server while the import dialog is closed.
    let scanState = { id:"batch",root:"Photos",running:true,phase:"checking",check_seconds:37,
      total:100,imported:0,failed:0,retained:0,deferred:0,error:null };
    let otherJobs = [];
    const jobStatus = (r) => r.fulfill({ json:{jobs: otherJobs, picture_scan:scanState} });
    await page.route("**/api/transfer-jobs",jobStatus);
    await page.reload();
    const operations = page.getByRole("button", {name:/File operation details/});
    await operations.getByText("Checking transfers").waitFor();
    await operations.click();
    const progress = page.getByRole("menu").getByRole("progressbar", { name: "Pictures scan" });
    await progress.waitFor();
    assert.equal(await progress.getAttribute("aria-valuenow"), null);
    scanState = {...scanState,phase:"importing",remaining_seconds:420,imported:38,failed:1,deferred:2,retained:1};
    await page.locator('.file-operation-menu [role="progressbar"][aria-valuenow="42"]').waitFor();
    await operations.getByText("42%").waitFor();
    await operations.getByText(/7 min left/).waitFor();
    assert.equal(await page.getByRole("menu").getByRole("button", {name:"Cancel operation"}).count(), 0);
    if (process.env.DRIVE_SCREENSHOT)
      await page.screenshot({path: process.env.DRIVE_SCREENSHOT + ".scan-progress.png"});
    await operations.click();
    await button("Import").click();
    assert.ok(await scan.isDisabled());
    await modal.locator('[role="progressbar"][aria-valuenow="42"]').waitFor();
    await button("Close import").click();
    await page.setViewportSize({width:390,height:844});
    await operations.click();
    await progress.waitFor();
    const menuBox = await page.locator(".file-operation-menu").boundingBox();
    assert.ok(menuBox.x >= 0 && menuBox.x + menuBox.width <= 390);
    if (process.env.DRIVE_SCREENSHOT)
      await page.screenshot({path: process.env.DRIVE_SCREENSHOT + ".scan-mobile.png", animations:"disabled"});
    await page.setViewportSize({width:1280,height:720});
    otherJobs = [{id:"copy",status:"running",operation:"copy",source_root:"Photos",
      dest_root:"Photos",paths:["entry.jpg"],dest_path:"folder",created_at:Date.now(),
      total_entries:2,completed_entries:1,total_bytes:50,transferred_bytes:25}];
    const cancelCopy = page.getByRole("menu").getByRole("button", {name:"Cancel operation"});
    await cancelCopy.waitFor();
    assert.equal(await cancelCopy.count(),1);
    await progress.waitFor();
    scanState = {...scanState,running:false,phase:"finished",imported:96};
    await progress.waitFor({state:"detached"});
    await cancelCopy.waitFor();
    await operations.click();
    otherJobs = [];
    await operations.waitFor({state:"detached"});
    await page.unroute("**/api/transfer-jobs",jobStatus);
    console.log("Scheduled scan, mobile/desktop progress and concurrent copy controls passed");
    await button("Import").click();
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
    await button("Date taken").click();
    await button("Year").click();
    const years = page.getByRole("group", {name:"Years"});
    const firstYear = await years.locator("button").nth(1).textContent();
    await button("Earlier years").click();
    await button("Later years").click();
    assert.equal(await years.locator("button").nth(1).textContent(), firstYear);
    while (Number(await years.locator("button").nth(1).textContent()) > 2022)
      await button("Earlier years").click();
    while (Number(await years.locator("button").nth(9).textContent()) < 2022)
      await button("Later years").click();
    await button("2022").click();
    await button("Month").click();
    const months = page.getByRole("group", {name:"Months"});
    assert.equal(await months.locator("button").count(), 12);
    await months.locator("button").nth(9).click();
    await button("2022-10-28").click();
    assert.equal(await button("Image type").evaluate(el=>getComputedStyle(el).justifyContent), "flex-start");
    await button("Image type").click();
    assert.equal(await button("Generated & exported").evaluate(el=>getComputedStyle(el).justifyContent), "flex-start");
    for (const row of await page.locator(".picture-field-menu:popover-open > button").all())
      assert.equal(await row.evaluate(el=>getComputedStyle(el).justifyContent), "flex-start");
    await button("Generated & exported").click();
    await button("Save details").click();
    await button("Save details").waitFor({state:"detached"});
    await button("Add to album").click();
    await modal.getByRole("button",{name:"New album"}).click();
    await modal.getByLabel("Album name").fill("Quick Picks");
    await button("Create and add").click();
    await modal.waitFor({state:"hidden"});
    if (process.env.DRIVE_SCREENSHOT) await page.screenshot({path:process.env.DRIVE_SCREENSHOT+".inspector.png"});
    await button("Hide from camera roll").click();
    await page.getByRole("link",{name:"Hidden pictures",exact:true}).waitFor();
    assert.equal(await page.locator(".photos-tile").count(),0);
    await page.getByRole("link",{name:"Hidden pictures",exact:true}).click();
    await page.locator(".photos-tile").click();
    await button("Show in camera roll").click();
    await page.getByRole("link",{name:"Hidden pictures",exact:true}).waitFor({state:"detached"});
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
    const duplicates = nav.getByRole("link", {name:"Duplicates", exact:true});
    assert.equal(await duplicates.count(), 0);
    const originalBytes = require("node:fs").readFileSync("ios/App/Assets.xcassets/AppIcon.appiconset/Icon.png");
    const larger = Buffer.concat([originalBytes, Buffer.from("extra bytes")]);
    const added = await page.request.post(library+"/import?name=larger.png", {
      data:larger, headers:{"X-NasFiles-Request":"1","Content-Type":"application/octet-stream"},
    });
    assert.ok(added.ok());
    await page.reload();
    await duplicates.click();
    await page.getByText("1 confirmed duplicates", {exact:true}).waitFor();
    assert.equal(await page.locator('.similarity-bar[data-match="identical"]').count(), 2);
    await button("Auto-clean duplicates").click();
    await modal.getByRole("button",{name:"Auto-clean duplicates"}).click();
    await duplicates.waitFor({state:"detached"});
    const cleaned = (await (await page.request.get(library)).json());
    assert.equal(cleaned.photos[0].name,"larger.png");
    assert.equal(cleaned.deleted[0].path,original.path);
    await change("restore", original.path);
    await change("forget", cleaned.photos[0].path);
    await page.reload();
    await tile.waitFor();
    console.log("Verified identical pixels, larger original kept, duplicate restored and navigation updated");
    if (process.env.DRIVE_GROUP_FILE) {
      await page
        .locator("input[type=file]")
        .setInputFiles(process.env.DRIVE_GROUP_FILE);
      await button("Open faces.jpg").waitFor();
      mapOffline = true;
      await navigate("Map");
      await page.locator(".picture-map canvas").waitFor();
      await page.locator(".city-label").first().waitFor();
      await page.getByText("Offline map", { exact: true }).waitFor();
      mapOffline = false;
      if (process.env.DRIVE_SCREENSHOT)
        await page.screenshot({
          path: process.env.DRIVE_SCREENSHOT + ".map.png",
        });
      await button("Toggle Map").click();
      const cityLink = nav.getByRole("group",{name:"Cities"}).getByRole("link").first();
      const city = await cityLink.getAttribute("title");
      assert.ok(city && city !== "Other locations");
      const topCities = page.getByRole("region", {name: "Top cities"});
      const monthUI = gallery.locator(".picture-timeline h2, [data-month], .scroll-date, .picture-month");
      assert.equal(await tile.count(), 0);
      assert.equal(await monthUI.count(), 0);
      const marker = button("View 1 item at this location");
      await marker.locator("img").evaluate((image) => image.decode());
      await marker.click();
      await gallery.getByRole("heading", { name: "Location", exact: true }).waitFor();
      await page.locator(".place-map .picture-map canvas").waitFor();
      await button("Open faces.jpg").waitFor();
      assert.equal(await monthUI.count(), 0);
      await button("All locations").click();
      await topCities.getByRole("button", {name: city + " 1 item"}).click();
      await gallery.getByRole("heading",{name:city,exact:true}).waitFor();
      await button("Open faces.jpg").waitFor();
      assert.equal(await monthUI.count(), 0);
      console.log("Stack and city navigation without dates or overview grid passed");
      await button("All locations").click();
      await cityLink.click();
      await gallery.getByRole("heading",{name:city,exact:true}).waitFor();
      await page.locator(".picture-map canvas").waitFor();
      await page.locator(".picture-map .leaflet-tile-loaded").first().waitFor();
      await button("Open faces.jpg").waitFor();
      await button("All locations").click();
      await navigate("People");
      await page.locator(".people-grid button").first().waitFor();
      await button("Toggle People").click();
      await nav.getByRole("group",{name:"People"}).getByRole("link").first().click();
      await page.setViewportSize({width:1280,height:800});
      await page.locator(".person-info figure").waitFor();
      await button("Open faces.jpg").click();
      await button("Set as key picture").click();
      await button("Key picture").waitFor();
      await button("Clear").click();
      const panel = page.locator(".person-info");
      await panel.locator(".person-name").hover();
      const pencil = panel.getByRole("button",{name:"Edit person name"});
      await pencil.click();
      await panel.getByLabel("Person name").fill("Cancel me");
      await page.keyboard.press("Escape");
      await pencil.click();
      await panel.getByLabel("Person name").fill("Family");
      await page.keyboard.press("Enter");
      await page.getByRole("heading", { name: "Family" }).waitFor();
      if (process.env.DRIVE_SCREENSHOT) await page.screenshot({path:process.env.DRIVE_SCREENSHOT+".person.png"});
      await button("Merge person").click();
      await modal.getByRole("searchbox").fill("Person");
      await modal.locator(".picker-list button").first().click();
      await modal.locator(".merge-pair img").first().evaluate(img=>img.decode());
      await button("Yes, merge").click();
      await button("All people").click();
      await page.waitForFunction(
        () => document.querySelectorAll(".people-grid button").length === 1,
      );
      await page.locator(".people-grid button").first().click();
      await button("Open faces.jpg").click();
      await button("Not this person").first().click();
      await page.getByText("Face moved to a new unnamed person.").waitFor();
      await button("All people").click();
      await page.waitForFunction(()=>document.querySelectorAll(".people-grid button").length===2);
      await button("Toggle Albums").click();
      if (process.env.DRIVE_SCREENSHOT)
        await page.screenshot({path:process.env.DRIVE_SCREENSHOT+".nav.png"});
      await navigate("Pictures");
      await button("Open faces.jpg").dblclick();
      await page.locator(".picture-map.mini canvas").waitFor();
      await page.locator(".picture-map.mini .leaflet-tile-loaded").first().waitFor();
      await page.waitForFunction(
        () => document.querySelector(".picture-canvas img")?.naturalWidth > 0,
      );
      if (process.env.DRIVE_SCREENSHOT)
        await page.screenshot({
          path: process.env.DRIVE_SCREENSHOT + ".face.png",
        });
      await button("Show all images with Model Example 42").click();
      await button("Clear EXIF filter").waitFor();
      assert.equal(await tile.count(),1);
      await button("Open faces.jpg").waitFor();
      await button("Clear EXIF filter").click();
      await button("Open faces.jpg").dblclick();
      await page.waitForFunction(()=>document.querySelector(".picture-canvas img")?.naturalWidth>0);
      console.log("Matching camera EXIF and clearing filter passed");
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
      await tile.first().click();
      await page.locator(".photos-grid input[type=checkbox]").first().check();
      await tile.last().click();
      await page.getByText("2 selected", {exact:true}).waitFor();
      await button("Image type").click();
      await button("Technical drawing").click();
      await button("Date taken").click();
      const day = await page.locator(".picture-days button").first().getAttribute("aria-label");
      await button(day).click();
      await button("Save details").click();
      await button("Save details").waitFor({state:"detached"});
      const batch = (await (await page.request.get(library)).json()).photos;
      assert.equal(batch.find(p=>p.name==="test.mp4").captured.slice(0,10),day);
      assert.equal(batch.find(p=>p.name==="test.mp4").kind,"video");
      assert.ok(batch.some(p=>p.kind==="drawing" && p.captured.slice(0,10)===day));
      await button("Clear").click();
      await page.locator(".picture-selection").waitFor({state:"detached"});
      console.log("Batch dates and technical drawing applied to mixed media");
      await button("Open test.mp4").dblclick();
      await page.locator(".picture-viewport video[controls]").waitFor();
      await button("Close").click();
      await page.getByRole("link", { name: "Pictures", exact: true }).click();
    }
    // Keep real routing, scrolling, filtering and thumbnail loading. Serve a
    // large catalogue without writing thousands of originals to the test NAS.
    const catalogue = Array.from({ length: 12000 }, (_, i) => {
      const month = String(12 - Math.floor(i / 1000)).padStart(2, "0");
      const second = 999 - (i % 1000);
      return {
        path: "Pictures/2025/" + month + "/01/" + i + ".jpg",
        name: "Image " + i,
        tags: i % 2 ? "odd" : "even",
        captured:
          "2025-" +
          month +
          "-01T00:" +
          String(Math.floor(second / 60)).padStart(2, "0") +
          ":" +
          String(second % 60).padStart(2, "0"),
        favorite: false,
        faces: [],
        exif: {},
        checksum: String(i),
      };
    });
    await page.route("**/api/photos/Photos", (route) =>
      route.request().method() === "GET"
        ? route.fulfill({ json: { albums: [], deleted: [], photos: catalogue } })
        : route.fulfill({ status: 204 }),
    );
    await page.route("**/thumbnail?*", (route) =>
      route.fulfill({ path: "ios/App/Assets.xcassets/AppIcon.appiconset/Icon.png" }),
    );
    const points = catalogue.slice(0, 12).map((photo, i) => ({
      ...photo,
      exif: { GPSLatitude: "51.2", GPSLongitude: i < 6 ? "7.1" : "7.1005" },
    }));
    const locations = (route) =>
      route.fulfill({ json: { albums: [], deleted: [], photos: points } });
    await page.route("**/api/photos/Photos", locations);
    // Force a new document for the synthetic catalogue. A second reload
    // during startup cancels the session requests in WebKit.
    await page.goto(url + "/photos?fixture=locations#map");
    const stack = button("View 12 items at this location");
    await stack.waitFor();
    assert.equal(await stack.locator("img").count(), 5);
    assert.equal(await tile.count(), 0);
    if (process.env.DRIVE_SCREENSHOT)
      await page.screenshot({path: process.env.DRIVE_SCREENSHOT + ".stack.png"});
    await stack.click();
    await tile.nth(11).waitFor();
    const side = await page.locator(".place-map").boundingBox();
    const grid = await page.locator(".picture-timeline").boundingBox();
    assert.ok(side.x >= grid.x + grid.width - 1);
    assert.equal(await gallery.locator("section[data-month], .picture-month, .scroll-date").count(), 0);
    if (process.env.DRIVE_SCREENSHOT)
      await page.screenshot({path: process.env.DRIVE_SCREENSHOT + ".place.png"});
    await page.goBack();
    await stack.waitFor();
    for (let i = 0; i < 3; i++)
      await page.locator(".leaflet-control-zoom-in").click();
    const halves = button("View 6 items at this location");
    await halves.nth(1).waitFor();
    await halves.first().click();
    await tile.nth(5).waitFor();
    assert.equal(await tile.count(), 6);
    await button("All locations").click();
    await halves.nth(1).waitFor();
    assert.equal(await tile.count(), 0);
    await page.unroute("**/api/photos/Photos", locations);
    console.log("Zoom-dependent stacks, five previews, location grid, side map and Back passed");
    const main = page.locator(".photos-layout main");
    const month = page.locator(".picture-month");
    const atBottom = async () => {
      await page.waitForFunction(() => {
        const el = document.querySelector(".photos-layout main");
        return el.scrollHeight > 10000 && el.scrollHeight - el.scrollTop - el.clientHeight <= 1;
      });
    };
    let maxMounted = 0;
    const scrub = async (fraction, monthNumber) => {
      await main.evaluate(
        (el, f) => (el.scrollTop = (el.scrollHeight - el.clientHeight) * f),
        fraction,
      );
      await page.waitForFunction((n) => {
        const label = new Date(2025, n - 1, 1).toLocaleDateString(undefined, {
          month: "long",
          year: "numeric",
        });
        return document.querySelector(".picture-month")?.title === label;
      }, monthNumber);
      const n = await tile.count();
      maxMounted = Math.max(maxMounted, n);
      assert.ok(n > 0 && n <= 60, n + " tiles mounted");
      assert.ok(
        await main.evaluate((el) => {
          const header = el.querySelector(".picture-header").getBoundingClientRect();
          const rect = el.getBoundingClientRect();
          return (
            Math.abs(header.top - rect.top) <= 1 &&
            !!document
              .elementFromPoint(rect.left + 65, rect.top + rect.height / 2)
              ?.closest(".photos-grid")
          );
        }),
      );
      assert.ok((await page.locator("section[data-month]").count()) <= 2);
    };
    const attempts = new Map();
    const busyThumbnail = async (route) => {
      const url = new URL(route.request().url());
      const key = url.searchParams.get("path");
      const count = (attempts.get(key) || 0) + 1;
      attempts.set(key, count);
      if (key.endsWith("/0.jpg") && count <= 4) {
        return route.fulfill({ status: 503 });
      }
      return route.fallback();
    };
    await page.route("**/thumbnail?*", busyThumbnail);
    await page.goto(url + "/photos");
    await button("Open Image 0").waitFor();
    await atBottom();
    assert.equal(await tile.last().getAttribute("aria-label"), "Open Image 0");
    assert.equal(await button("Open Image 11999").count(), 0);
    const visiblePreviews = () => page.waitForFunction(() => {
      const main = document.querySelector(".photos-layout main");
      const bottom = main.getBoundingClientRect().bottom;
      const top = main.querySelector(".picture-header").getBoundingClientRect().bottom;
      const visible = [...main.querySelectorAll(".photos-tile")].filter((el) => {
        const rect = el.getBoundingClientRect();
        return rect.bottom > top && rect.top < bottom;
      });
      return visible.length > 0 && visible.every((el) => el.querySelector("img")?.naturalWidth > 0);
    }, null, { timeout: 18000 });
    await visiblePreviews();
    const lastPath = catalogue[0].path;
    assert.equal(attempts.get(lastPath), 5);
    await main.evaluate(async (el) => {
      for (let i = 0; i < 24; i++) {
        el.scrollTop = el.scrollHeight * i / 25;
        await new Promise(requestAnimationFrame);
      }
    });
    await scrub(0.53, 7);
    await visiblePreviews();
    await scrub(1, 12);
    await visiblePreviews();
    assert.equal(attempts.get(lastPath), 5, "return to cached thumbnail");
    console.log("Fast scroll, repeated 503 recovery and thumbnail reuse passed");
    await page.unroute("**/thumbnail?*", busyThumbnail);
    const details = page.getByRole("region", { name: "Picture details", exact: true });
    const fullWidth = await main.evaluate((el) => el.clientWidth);
    const waitForFullGrid = async () => {
      // Closing details resizes the timeline. Let ResizeObserver update the
      // layout before testing the next scroll's month transition.
      await page.locator(".picture-selection").waitFor({state:"detached"});
      await page.waitForFunction((width) =>
        document.querySelector(".photos-layout main").clientWidth === width, fullWidth);
      await main.evaluate(() => new Promise(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      await atBottom();
    };
    const clearDetails = async () => {
      await button("Clear").click();
      await waitForFullGrid();
    };
    const checkedTiles = page.locator(".photos-grid input:checked");
    await button("Open Image 0").click();
    await details.waitFor();
    assert.equal(await checkedTiles.count(), 0);
    await button("Open Image 1").click();
    await details.getByText("Image 1", { exact: true }).waitFor();
    assert.equal(await checkedTiles.count(), 0);
    await button("Open Image 3").click({modifiers:["Meta"]});
    await page.getByText("2 selected", {exact:true}).waitFor();
    assert.equal(await checkedTiles.count(), 2);
    await clearDetails();
    await button("Open Image 0").click();
    await details.waitFor();
    await button("Open Image 3").click({modifiers:["Shift"]});
    await page.getByText("4 selected", {exact:true}).waitFor();
    assert.equal(await checkedTiles.count(), 4);
    await clearDetails();
    await button("Open Image 0").click();
    await page.getByRole("checkbox", {name: "Select Image 1", exact:true}).check();
    await page.getByText("1 selected", {exact:true}).waitFor();
    assert.equal(await checkedTiles.count(), 1);
    await button("Open Image 3").click();
    await page.getByText("2 selected", {exact:true}).waitFor();
    await button("Open Image 1").click();
    assert.equal(await checkedTiles.count(), 1);
    await button("Open Image 3").click();
    await waitForFullGrid();
    await button("Open Image 0").click();
    await details.waitFor();
    assert.equal(await checkedTiles.count(), 0);
    await clearDetails();
    console.log("Inspect without selecting, checkbox, Command and Shift selection passed");
    if (process.env.DRIVE_SCREENSHOT) {
      await tile
        .locator("img")
        .evaluateAll((images) => Promise.all(images.map((img) => img.decode())));
      await page.screenshot({ path: process.env.DRIVE_SCREENSHOT + ".end.png" });
    }
    await scrub(0, 1);
    assert.equal(await tile.first().getAttribute("aria-label"), "Open Image 11999");
    assert.equal(await button("Open Image 0").count(), 0);
    assert.equal(await month.getAttribute("data-direction"), "down");
    assert.equal(
      await page.locator(".scroll-date").textContent(),
      await month.getAttribute("title"),
    );
    await scrub(0.62, 8);
    assert.equal(await month.getAttribute("data-direction"), "up");
    assert.equal(
      await page.locator(".month-out").evaluate((el) => getComputedStyle(el).animationName),
      "fold-month",
    );
    if (process.env.DRIVE_SCREENSHOT) {
      await month.evaluate((el) => {
        for (const animation of el.getAnimations({ subtree: true })) {
          animation.pause();
          animation.currentTime = 85;
        }
      });
      await page
        .locator(".picture-toolbar")
        .screenshot({ path: process.env.DRIVE_SCREENSHOT + ".flip.png" });
    }
    await page.emulateMedia({ reducedMotion: "reduce" });
    await scrub(0.37, 5);
    assert.equal(await page.locator(".month-motion").isVisible(), false);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await scrub(0.85, 11);
    await nav.getByRole("link", { name: "Pictures", exact: true }).click();
    await atBottom();
    await button("Open Image 0").waitFor();
    await scrub(0.18, 3);

    // Background arrivals should not pull someone away from older pictures.
    const append = (day) => {
      for (let i = 0; i < 6; i++)
        catalogue.unshift({
          ...catalogue[0],
          path: "Pictures/2025/12/0" + day + "/" + i + ".jpg",
          name: "Arrival " + day + "-" + i,
          captured: "2025-12-0" + day,
        });
    };
    const refresh = async (day) => {
      append(day);
      await page.locator(".photos-heart").nth(12).click();
      await page
        .locator(".picture-count")
        .getByText(catalogue.length + " items")
        .waitFor();
    };
    const before = await main.evaluate((el) => el.scrollTop);
    await refresh(2);
    assert.ok(Math.abs((await main.evaluate((el) => el.scrollTop)) - before) <= 1);
    await scrub(1, 12);
    const previousHeight = await main.evaluate((el) => el.scrollHeight);
    await refresh(3);
    await atBottom();
    assert.ok((await main.evaluate((el) => el.scrollHeight)) > previousHeight);
    assert.equal(await tile.last().getAttribute("aria-label"), "Open Arrival 3-5");
    await page.getByRole("searchbox", { name: "Search photos" }).fill("odd");
    await button("Open Image 1").waitFor();
    await atBottom();
    await page.getByRole("searchbox", { name: "Search photos" }).fill("");
    await page.reload();
    await button("Open Arrival 3-5").waitFor();
    await atBottom();
    for (const width of [768, 390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await atBottom();
      await scrub(0, 1);
      await scrub(1, 12);
      assert.ok(await main.evaluate((el) => el.scrollWidth <= el.clientWidth));
      await month.evaluate((el) =>
        Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)),
      );
      const size = await page
        .locator(".month-current")
        .evaluate((el) => [el.clientWidth, el.scrollWidth]);
      if (process.env.DRIVE_SCREENSHOT)
        await page.screenshot({ path: process.env.DRIVE_SCREENSHOT + ".end-" + width + ".png" });
      assert.ok(size[0] > 0 && size[1] <= size[0] + 1);
    }
    console.log(
      "Virtual Pictures timeline passed for 12000 items and live arrivals, max sampled tiles " +
        maxMounted,
    );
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
