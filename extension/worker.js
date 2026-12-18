import { findMatch } from "./api.js";
import { choicesFor, today, validate } from "./planner.js";

const alarm = "seat-check";
const current = async () => (await chrome.storage.local.get("watch")).watch;
const running = watch => ["watching", "booking"].includes(watch?.phase);
let scan;
let pending = Promise.resolve();

// Serialize state changes, but never make Stop wait for network I/O.
function update(action) {
  const next = pending.then(async () => action(await current()));
  pending = next.catch(console.error);
  return next;
}

async function ensureMinuteAlarm() {
  const existing = await chrome.alarms.get(alarm);
  const nextMinute = (Math.floor(Date.now() / 60000) + 1) * 60000;
  if (existing?.scheduledTime === nextMinute && existing.periodInMinutes === 1) return;
  await chrome.alarms.create(alarm, { when: nextMinute, periodInMinutes: 1 });
}

async function save(watch) {
  await chrome.storage.local.set({ watch });
  if (running(watch)) await ensureMinuteAlarm();
  else await chrome.alarms.clear(alarm);
  const badges = { watching: "ON", booking: "…", held: "✓", attention: "!" };
  await chrome.action.setBadgeBackgroundColor({ color: watch.phase === "attention" ? "#a03728" : "#156956" });
  await chrome.action.setBadgeText({ text: badges[watch.phase] ?? "" });
}

let openingAudio;
async function sound(success) {
  try {
    const contexts = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
    if (!contexts.length) {
      openingAudio ??= chrome.offscreen.createDocument({
        url: "audio.html", reasons: ["AUDIO_PLAYBACK"], justification: "Play seat availability and reservation alerts."
      }).finally(() => { openingAudio = null; });
    }
    await openingAudio;
    return await chrome.runtime.sendMessage({ type: "tone", success }) === true;
  } catch (error) {
    console.error("Could not play the seat alert", error);
    return false;
  }
}

async function notify(watch, title, message, silent) {
  await chrome.notifications.create(watch.id, {
    type: "basic", iconUrl: "icons/128.png", silent, title,
    message: `${watch.plan.movie.title} — ${message}`
  });
}

async function finish(watch, phase, message, expires) {
  await save({ ...watch, phase, message, expires, checked: Date.now() });
  const held = phase === "held";
  const alerted = (held && watch.selectionAlerted) || await sound(held);
  await notify(watch, held ? "Seats held • Finish payment" : "Center Seat needs your attention", message, alerted);
}

async function check() {
  const watch = await current();
  if (!running(watch)) return;
  if (watch.phase === "booking") {
    if (Date.now() - watch.opened <= 90000) return;
    if (watch.waiting && await chrome.tabs.sendMessage(watch.tabId, { type: "queue", id: watch.id }).catch(() => null))
      return;
    await update(live => {
      if (live.id === watch.id && live.phase === "booking" && live.opened === watch.opened)
        return finish(live, "attention", "Check the booking tab. The hold could not be confirmed.");
    });
    return;
  }
  if (scan) return;
  const controller = scan = new AbortController();
  const commit = action => update(live => {
    if (live.id === watch.id && live.phase === "watching") return action(live);
  });
  try {
    if (watch.plan.date && watch.plan.date < today()) {
      await commit(live => finish(live, "attention", "Your preferred date has passed. Pick a new date."));
      return;
    }
    const { match, maps, alternative, opensAt } = await findMatch(watch.plan, controller.signal);
    await commit(async live => {
      const checked = Date.now();
      if (!match) {
        const strict = choicesFor(live.plan).join() === "center";
        const message = opensAt ? `Sales for a matching show open ${new Date(opensAt).toLocaleString("en-GB", {
          timeZone: "Asia/Dhaka", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit"
        })} Dhaka time. Checking each minute.`
          : !maps ? "No matching shows on sale for your date, format, halls, time and budget."
          : `Checked ${maps} seat map${maps === 1 ? "" : "s"}. ${strict
            ? "Exact center seats are unavailable within budget."
            : "No group fits your seat choices and budget yet."}`;
        await save({ ...live, checked, miss: true, message, alternative });
        if (!live.miss) sound(false).catch(console.error);
        return;
      }
      const tab = await chrome.tabs.create({ url: "about:blank", active: false });
      await save({ ...live, phase: "booking", tabId: tab.id, opened: checked, checked,
        match, alternative: null, message: "Trying to hold your seats in the booking tab…" });
      try {
        await chrome.tabs.update(tab.id, {
          active: true, url: `https://starcineplex.com/shows/${match.showId}/seats`
        });
      } catch {
        await finish(await current(), "attention", "Could not open the seat map. Restart your watch.");
      }
    });
  } catch (error) {
    if (!controller.signal.aborted) await commit(live => save({ ...live, checked: Date.now(), alternative: null,
      message: `Check failed. ${error.message} Retrying next minute.` }));
  } finally {
    if (scan === controller) scan = null;
  }
}

async function popupAction(message) {
  if (message.type === "test") return sound(true);
  if (message.type === "start") {
    validate(message.plan);
    await update(watch => {
      if (running(watch)) throw Error("Stop the active watch first.");
      return save({ id: crypto.randomUUID(), phase: "watching", plan: message.plan, message: "Checking showtimes…" });
    });
    check().catch(console.error);
  } else if (message.type === "positions" || message.type === "venues") {
    await update(async watch => {
      if (watch?.id !== message.id || watch.phase !== "watching") throw Error("Watch changed.");
      const plan = { ...watch.plan, [message.type]: message[message.type] };
      validate(plan);
      scan?.abort();
      scan = null;
      await chrome.storage.local.set({ draft: plan });
      return save({ id: crypto.randomUUID(), phase: "watching", plan,
        message: "Checking your updated preferences…" });
    });
    check().catch(console.error);
  } else if (message.type === "stop") {
    await update(watch => {
      if (watch?.id !== message.id || !running(watch)) return;
      scan?.abort();
      scan = null;
      return save({ ...watch, phase: "stopped", message: "Watch stopped." });
    });
  }
  return true;
}

function bookingAction(message, sender) {
  return update(async watch => {
    if (watch?.phase !== "booking" || sender.tab?.id !== watch.tabId || sender.frameId !== 0) return;
    const url = new URL(sender.url);
    if (url.origin !== "https://starcineplex.com") return;
    const seatPage = url.pathname === `/shows/${watch.match.showId}/seats`;
    if (message.type === "load" && (seatPage || url.pathname === "/checkout"))
      return { id: watch.id, ...watch.match };
    if (message.id !== watch.id) return;
    if (message.type === "waiting" && seatPage && !watch.begun) {
      const waiting = message.waiting === true;
      await save({ ...watch, waiting, opened: Date.now(), message: waiting
        ? "Waiting for Star Cineplex to let you in." : "Checking seats and prices in the booking tab…" });
      return true;
    }
    if (message.type === "begin" && seatPage && !watch.begun) {
      await save({ ...watch, waiting: false, begun: true, opened: Date.now(), message: "Trying to hold your seats in the booking tab…" });
      return true;
    }
    if (message.type === "selected" && seatPage && watch.begun && !watch.selectionAlerted) {
      const text = "Seats selected. Waiting for Star Cineplex to confirm the hold.";
      if (!await sound(true)) await notify(watch, "Seats selected", text, false);
      await save({ ...watch, selectionAlerted: true, message: text });
      return;
    }
    if (message.type === "stale" && !watch.begun) {
      await save({ ...watch, phase: "watching", tabId: null, match: null, miss: true,
        message: "Those seats changed. Checking again next minute." });
      if (!watch.miss) sound(false).catch(console.error);
      return;
    }
    if (message.type === "held" && watch.begun && message.expires > Date.now()) {
      const { venue, hall, format, seats } = watch.match;
      const details = [venue, hall, format, seats.map(s => s.label).join(", ")].filter(Boolean).join(" · ");
      await finish(watch, "held", `${details}. Complete payment now.`, message.expires);
    } else if (message.type === "attention") {
      await finish(watch, "attention", message.message);
    }
  });
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.type === "tone") return;
  const popup = sender.url === chrome.runtime.getURL("popup.html");
  const task = popup ? popupAction(message) : bookingAction(message, sender);
  task.then(value => reply(value ?? null), error => reply({ error: error.message }));
  return true;
});

chrome.alarms.onAlarm.addListener(event => {
  if (event.name === alarm) check().catch(console.error);
});

chrome.tabs.onRemoved.addListener(tabId => {
  update(watch => {
    if (watch?.phase === "booking" && tabId === watch.tabId)
      return finish(watch, "attention", "Booking tab closed before the hold could be confirmed.");
  });
});

chrome.notifications.onClicked.addListener(async id => {
  const watch = await current();
  if (watch?.id !== id || !watch.tabId) return;
  const tab = await chrome.tabs.get(watch.tabId).catch(() => null);
  if (!tab?.url?.startsWith("https://starcineplex.com/")) return;
  await chrome.windows.update(tab.windowId, { focused: true });
  await chrome.tabs.update(tab.id, { active: true });
});

update(async watch => {
  if (running(watch)) await ensureMinuteAlarm();
});

chrome.tabs.onUpdated.addListener((id, change) => {
  if (!change.url?.startsWith("https://starcineplex.com/login")) return;
  update(watch => {
    if (watch?.phase === "booking" && watch.tabId === id)
      return finish(watch, "attention", "Sign in to Star Cineplex and review the booking tab.");
  });
});
