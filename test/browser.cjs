// Run with Playwright Core and Chromium. All site traffic is intercepted.
const assert = require("node:assert/strict");
const { resolve } = require("node:path");
const { chromium } = require("playwright-core");

const { appendFileSync, cpSync, mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const site = "https://starcineplex.com";
const id = n => "00000000-0000-0000-0000-" + String(n).padStart(12, "0");
const org = "0ab00001-0000-0000-0000-000000000001";
const movie = { id: id(1), title: { en: "Avengers: Doomsday" }, slug: "avengers-doomsday", formats: ["2D", "3D"] };
const venues = ["Bashundhara City Shopping Mall, Panthapath", "SKS Tower, Mohakhali", "Sony Square, Mirpur"].map((name, i) =>
  ({ id: id(i+2), name: { en: name }, ownerOrgId: org, isActive: true }));
const halls = venues.flatMap((v, i) => ["Premium", "Atmos", "Royal"].map((tier, j) =>
  ({ id: id(10 + i * 3 + j), venueId: v.id, name: { en: "Hall " + (j+1) }, tier, isActive: true })));
const show = { id: id(30), movieId: movie.id, date: "2099-01-02", time: "19:30", ownerOrgId: org,
  status: "Selling", format: "3D", venueId: venues[0].id, hallId: halls[1].id, availableSeats: 6,
  pricing: [{ category: "premium", price: 60000 }] };
const map = { showId: show.id, onlineSalesOpen: true, seats: Array.from({ length: 6 }, (_, i) =>
  ({ seatId: "A" + (i+1), row: "A", column: i+1, category: "premium", status: "Available" })) };
let mode = "hold";
function seatPage() {
  if (mode === "refused") return '<div data-testid="waiting-room-refused">Please try again later</div>';
  const room = ["hold", "stop"].includes(mode) ? `<section id="room" data-testid="waiting-room-holding">
    <span data-testid="waiting-room-countdown">02m 10s</span></section>` : "";
  const buttons = (mode === "hold" ? map.seats.map(s => ({ ...s, seatId: "B" + s.column })) : map.seats).map(s => `<button data-seat-id="${s.seatId}" data-seat-state="available"
    aria-label="Row A seat ${s.seatId}, available, Premium, ৳${mode === "price" ? 650 : 600}">${s.seatId}</button>`).join("");
  return `<!doctype html>${room}<span data-testid="show-format-badge" data-format="${mode === "format" ? "2D" : "3D"}"></span>
  ${buttons}<button id="proceed" disabled>Continue</button>
  <script>
    const ids = [];
    for (const button of document.querySelectorAll("[data-seat-id]")) button.onclick = () => {
      button.dataset.seatState = "selected";
      ids.push(button.dataset.seatId);
      proceed.disabled = false;
      proceed.ariaLabel = "Proceed to checkout with " + ids.length + " seats for ৳" + (ids.length * 600).toLocaleString("en-IN");
    };
    proceed.onclick = () => { document.body.dataset.proceeded = "yes"; };
    window.confirmHold = () => {
      sessionStorage.setItem("tenant-direct-checkout", JSON.stringify({
        showId: "${show.id}", seatIds: ids, lockTicketId: "fixture", holdExpiresAt: new Date(Date.now()+120000)
      }));
      history.pushState(null, "", "/checkout?lang=en");
    };
  </script>`;
}

(async () => {
  // The service worker can shut down between alarms. Keep the fake API across restarts.
  const extension = mkdtempSync(resolve(tmpdir(), "center-seat-test-"));
  cpSync(resolve(__dirname, "../extension"), extension, { recursive: true });
  // Measure the extension's own Web Audio output while the test browser stays muted.
  appendFileSync(resolve(extension, "audio.js"), `
    const originalConnect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (destination, ...args) {
      if (destination instanceof AudioDestinationNode) {
        const analyser = this.context.createAnalyser();
        originalConnect.call(this, analyser);
        const samples = new Float32Array(analyser.fftSize);
        const timer = setInterval(() => {
          analyser.getFloatTimeDomainData(samples);
          if (samples.some(s => Math.abs(s) > 0.02)) {
            localStorage.audioPeak = Date.now();
            clearInterval(timer);
          }
        }, 20);
        setTimeout(() => clearInterval(timer), 1500);
      }
      return originalConnect.call(this, destination, ...args);
    };`);
  appendFileSync(resolve(extension, "worker.js"), `
    self.runCheck = check;
    self.fetch = async url => {
      if (url.endsWith("/availability")) return Response.json((await chrome.storage.local.get("fixture")).fixture || ${JSON.stringify(map)});
      if (url.includes("shows?movieId=")) return Response.json((await chrome.storage.local.get("listing")).listing || []);
      throw Error("Unexpected API call");
    };`);
  const browser = await chromium.launchPersistentContext("", {
    executablePath: process.env.CHROMIUM || "/usr/bin/chromium", headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, "--host-resolver-rules=MAP * ~NOTFOUND"]
  });
  try {
    const errors = [];
    browser.on("weberror", e => errors.push(e.error().message));
    await browser.route(/^https?:/, route => {
      const url = new URL(route.request().url());
      if (url.origin === site) return route.fulfill({
        contentType: "text/html; charset=utf-8", body: url.pathname.startsWith("/shows/") ? seatPage() : "<title>Movie</title>"
      });
      const data = { "/catalog/api/venues": venues, "/catalog/api/halls": halls, ["/catalog/api/movies/" + movie.slug]: movie };
      return data[url.pathname] ? route.fulfill({ json: data[url.pathname] }) : route.abort();
    });
    const worker = browser.serviceWorkers()[0] || await browser.waitForEvent("serviceworker", { timeout: 8000 });
    const page = browser.pages()[0];
    await page.goto(site + "/movies/" + movie.slug);
    const cdp = await browser.newCDPSession(page);
    const [popup] = await Promise.all([
      browser.waitForEvent("page"),
      cdp.send("Target.createTarget", { background: true, url: new URL("popup.html", worker.url()).href })
    ]);
    popup.setDefaultTimeout(7000);
    await popup.setViewportSize({ width: 400, height: 598 });
    popup.on("console", m => { if (m.type() === "error") console.error(m.text()); });
    const shot = async name => {
      if (process.env.SHOTS) await popup.screenshot({ path: resolve(process.env.SHOTS, name + ".png"), fullPage: true });
    };
    const click = selector => popup.locator(selector).first().click();
    const state = () => popup.evaluate(async () => (await chrome.storage.local.get("watch")).watch);
    const seatAlarm = () => popup.evaluate(() => chrome.alarms.get("seat-check"));
    const phase = name => popup.waitForFunction(name => document.querySelector("#phase").textContent === name, name);
    await popup.locator("#plan").waitFor({state:"visible"}).catch(async e => {
      console.error(await popup.locator("body").innerText()); throw e;
    });
    await popup.bringToFront();
    await click("#sound");
    await popup.fill("#date", "2099-01-02");
    assert.equal(await popup.locator("#earliest").getAttribute("aria-pressed"), "false");
    await click("#earliest");
    assert.equal(await popup.locator("#date").inputValue(), "");
    await click('[value=Evening]');
    assert.ok(await popup.isChecked('#formats [value="all"]'));
    await click('#formats [value="2D"]');
    assert.ok(await popup.isChecked('#formats [value="2D"]'));
    await click('#formats [value="3D"]');
    await popup.fill("#budget", "1200");
    await click("#pick");
    await click(".hall:nth-child(2) input");
    await click(".branch:nth-child(2) .hall:nth-child(2) input");
    await click(".branch:nth-child(1) .hall:nth-child(1) input");
    const badges = () => popup.locator(".hall b").allTextContents().then(values => values.slice(0, 6));
    assert.deepEqual(await badges(), ["3", "1", "", "", "2", ""]);
    await shot("theaters");
    await click("#rankHalls");
    await click("#priorityList li:nth-child(2) button:first-of-type");
    await shot("hall-order");
    assert.deepEqual(await badges(), ["3", "2", "", "", "1", ""]);
    await click("#done");
    await click("#pick");
    assert.deepEqual(await badges(), ["3", "2", "", "", "1", ""]);
    await click(".branch:nth-child(2) > label input");
    assert.deepEqual(await badges(), ["3", "2", "", "4", "1", "5"]);
    await click("#cancel");
    await click("#placement");
    await click('#choices [value="center"]');
    assert.equal(await popup.locator("#saveSeats").isDisabled(), true);
    await click('#choices [value="any"]');
    await click('#choices [value="lastCenter"]');
    assert.equal(await popup.locator('#choices [value="any"] + span').textContent(), "2");
    await click("#cancelSeats");
    await shot("watch");
    assert.ok(await popup.locator("#start").evaluate(el => el.getBoundingClientRect().bottom <= innerHeight),
      "Start watching should fit in the popup");
    await popup.evaluate(show => chrome.storage.local.set({ listing: [{ ...show, format: "2D" }] }), show);
    await click("#start");
    await phase("Watching for seats");
    await popup.waitForFunction(() => document.querySelector("#message").textContent.includes("No matching"));
    assert.equal((await state()).miss, true);
    assert.equal((await state()).plan.format, "3D");
    assert.match(await popup.locator("#summary").textContent(), /3D/);
    const alarm = await seatAlarm();
    assert.equal(alarm.periodInMinutes, 1);
    assert.equal(alarm.scheduledTime % 60000, 0, "Checks must be scheduled on the minute");
    assert.ok(alarm.scheduledTime <= Date.now() + 60000);
    await shot("progress");
    await popup.reload();
    await click("#editVenues");
    await popup.locator(".hall input").first().waitFor({state:"attached"});
    assert.deepEqual(await badges(), ["3", "2", "", "", "1", ""]);
    await click("#rankHalls");
    await click("#priorityList li:first-child button:last-of-type");
    // Simulate an existing watch that used to check at 33 seconds past the minute.
    await popup.evaluate(() => chrome.alarms.create("seat-check", {
      when: Math.floor(Date.now() / 60000) * 60000 + 93000, periodInMinutes: 1
    }));
    await click("#done");
    await popup.waitForFunction(() => !document.querySelector("#theaters").open);
    assert.equal((await state()).plan.venues[0].halls[1].priority, 1);
    await popup.waitForFunction(() => document.querySelector("#message").textContent.includes("No matching"));
    const { scheduledTime } = await seatAlarm();
    assert.equal(scheduledTime % 60000, 0);
    assert.ok(scheduledTime <= Date.now() + 60000);
    if (process.env.WAIT_FOR_ALARM) {
      let next;
      do {
        await new Promise(resolve => setTimeout(resolve, 250));
        next = await state();
      } while (next.checked < scheduledTime && Date.now() < scheduledTime + 15000);
      const delay = next.checked - scheduledTime;
      assert.ok(delay >= 0 && delay < 15000, `Expected a check on the minute, got offset ${delay}ms`);
      assert.equal((await seatAlarm()).scheduledTime, scheduledTime + 60000);
      assert.match(next.message, /^No matching/);
      console.log("Checked", delay, "ms after the minute.");
    }
    await click("#manage");
    await popup.locator("#plan").waitFor({state:"visible"});
    assert.equal((await state()).phase, "stopped");
    assert.ok(await popup.isChecked('#formats [value="3D"]'));
    await popup.evaluate(show => chrome.storage.local.set({ listing: [show] }), show);
    mode = "stop";
    const [waitingTab] = await Promise.all([browser.waitForEvent("page"), click("#start")]);
    await phase("Waiting room");
    await click("#manage");
    await popup.locator("#plan").waitFor({state:"visible"});
    await waitingTab.evaluate(() => document.getElementById("room").remove());
    await waitingTab.waitForTimeout(1100);
    assert.equal(await waitingTab.locator('[data-seat-state="selected"]').count(), 0);
    assert.equal((await state()).phase, "stopped");
    assert.equal(await seatAlarm(), undefined);
    for (const [scenario, expected] of [["format", /confirm the 3D format/], ["refused", /could not admit/]]) {
      mode = scenario;
      await click("#start");
      await phase("Action needed");
      assert.match((await state()).message, expected);
      assert.equal(await browser.pages().at(-1).locator('[data-seat-state="selected"]').count(), 0);
      await click("#manage");
    }
    mode = "price";
    await click("#start");
    await phase("Action needed");
    assert.match((await state()).message, /price changed/);
    assert.equal(await browser.pages().at(-1).locator('[data-seat-state="selected"]').count(), 0);
    await click("#manage");
    mode = "hold";
    const blocked = { ...map, seats: ["A", "B", "C", "D", "E"].flatMap(row =>
      map.seats.map(s => ({ ...s, row, seatId: row + s.column, status: row === "B" ? "Available" : "Booked" }))) };
    await popup.evaluate(fixture => chrome.storage.local.set({ fixture }), blocked);
    await click("#start");
    await popup.locator("#alternative").waitFor({state:"visible"});
    assert.equal((await state()).phase, "watching");
    assert.match(await popup.locator("#alternative").textContent(), /B3, B4/);
    assert.match(await popup.locator("#alternative").textContent(), /3D/);
    await shot("nearby");
    await click("#editPositions");
    await click('#choices [value="lastCenter"]');
    await click('#choices [value="nearby"]');
    await click('#choices [value="any"]');
    await shot("positions");
    await popup.evaluate(async () => {
      if ((await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length)
        await chrome.offscreen.closeDocument();
      localStorage.removeItem("audioPeak");
    });
    const [seatTab] = await Promise.all([browser.waitForEvent("page", { timeout: 7000 }), click("#saveSeats")]);
    await phase("Waiting room");
    await popup.waitForFunction(() => document.querySelector("#message").textContent.includes("02m 10s"));
    await shot("waiting");
    await seatTab.evaluate(() => {
      const room = document.getElementById("room");
      room.dataset.testid = "waiting-room";
      room.innerHTML = '<span data-testid="waiting-room-position">42</span>';
    });
    await popup.waitForFunction(() => document.querySelector("#message").textContent.includes("queue is 42"));
    if (process.env.WAIT_FOR_ALARM) await seatTab.waitForTimeout(31000);
    // Simulate a long queue and exercise the service worker's booking timeout.
    await popup.evaluate(async () => {
      const { watch } = await chrome.storage.local.get("watch");
      await chrome.storage.local.set({ watch: { ...watch, opened: Date.now() - 120000 } });
    });
    await browser.serviceWorkers()[0].evaluate(() => self.runCheck());
    assert.equal((await state()).waiting, true);
    assert.equal((await state()).phase, "booking");
    assert.equal(await seatTab.locator('[data-seat-state="selected"]').count(), 0);
    await seatTab.evaluate(() => document.getElementById("room").remove());
    await seatTab.locator('body[data-proceeded="yes"]').waitFor({ state: "attached", timeout: 4000 });
    assert.equal((await state()).phase, "booking");
    await popup.waitForFunction(() => !!localStorage.audioPeak, null, { timeout: 2200, polling: 50 })
      .catch(() => assert.fail("No audible signal after verified selection while checkout was pending"));
    assert.equal((await state()).selectionAlerted, true);
    await seatTab.evaluate(() => window.confirmHold());
    await phase("Seats held").catch(async e => {
      const tab = browser.pages().at(-1);
      console.error(await state(), tab.url(), await tab.content(), errors);
      throw e;
    });
    const held = await state();
    assert.equal(held.phase, "held");
    assert.deepEqual(held.plan.positions, ["center", "lastCenter", "nearby", "any"]);
    assert.equal(held.match.position, "nearby");
    assert.equal(held.match.format, "3D");
    assert.deepEqual(held.match.seats.map(s => s.id), ["B3", "B4"]);
    assert.equal(held.match.total, 120000);
    assert.equal(await seatAlarm(), undefined);
    assert.equal(await popup.evaluate(async () => (await chrome.runtime.getContexts({contextTypes:["OFFSCREEN_DOCUMENT"]})).length), 1);
    await shot("held");
    assert.deepEqual(errors, []);
    console.log("Passed popup, alarms, formats, waiting room, stop, price change, selection audio and hold confirmation.");
  } finally {
    await browser.close();
    rmSync(extension, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
