// Only the seat tab created for this watch can claim a selection.
(async () => {
  const match = await chrome.runtime.sendMessage({ type: "load" });
  if (!match?.id) return;

  let stopped = false;
  chrome.storage.onChanged.addListener(({ watch }) => {
    if (watch && (watch.newValue?.id !== match.id || watch.newValue.phase !== "booking")) stopped = true;
  });
  const send = (type, extra) => chrome.runtime.sendMessage({ type, id: match.id, ...extra });
  const seatPath = `/shows/${match.showId}/seats`;
  const byId = id => document.querySelector(`button[data-seat-id="${CSS.escape(id)}"]`);
  const selected = () => [...document.querySelectorAll('button[data-seat-state="selected"]')];
  const sameSeats = ids => Array.isArray(ids) && ids.length === match.seats.length &&
    match.seats.every(seat => ids.includes(seat.id));

  function problem() {
    if (document.querySelector('[data-testid="waiting-room-refused"]'))
      return "Star Cineplex could not admit you. Check the waiting room in the booking tab.";
    if (document.querySelector('[data-testid="tenant-seats-signin-prompt"]'))
      return "Sign in to Star Cineplex to finish the hold.";
    if (document.querySelector('[data-testid="tenant-seats-hold-error"], [data-testid="tenant-seats-turnstile-unavailable"]'))
      return "The site needs your attention. Check the booking tab.";
  }

  function queueStatus() {
    const label = name => document.querySelector(`[data-testid="waiting-room-${name}"]`)?.textContent.trim();
    if (document.querySelector('[data-testid="waiting-room-holding"]')) {
      const countdown = label("countdown");
      if (countdown) return `Sale opens in ${countdown}`;
      const opens = label("opens-at");
      return opens ? `Sale opens ${opens}` : "The sale is about to open.";
    }
    if (document.querySelector('[data-testid="waiting-room"]')) {
      const position = label("position");
      return position ? `Your place in the queue is ${position}.` : "Waiting for admission.";
    }
    if (document.querySelector('[data-testid="waiting-room-checking"], [data-testid="waiting-room-turnstile"]'))
      return "Checking admission. Complete any verification in the booking tab.";
  }

  let waiting = false;
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (!stopped && waiting && message.type === "queue" && message.id === match.id)
      reply(queueStatus() || "Checking admission…");
  });

  async function waitForMap() {
    let deadline = Date.now() + 30000;
    while (!stopped && location.pathname === seatPath) {
      const error = problem();
      if (error) throw Error(error);
      const inRoom = Boolean(queueStatus());
      if (inRoom !== waiting) {
        if (await send("waiting", { waiting: inRoom }) !== true) return false;
        waiting = inRoom;
        deadline = Date.now() + 30000;
        continue;
      }
      if (!waiting) {
        if (match.seats.every(s => byId(s.id))) return true;
        if (Date.now() >= deadline) throw Error("Seat map unavailable. Check for sign-in or verification.");
      }
      await new Promise(resolve => setTimeout(resolve, waiting ? 1000 : 100));
    }
    return false;
  }

  async function waitFor(read, timeout, message) {
    const end = Date.now() + timeout;
    do {
      if (stopped) throw Error("Watch stopped.");
      const result = read();
      if (result) return result;
      const error = problem();
      if (error) throw Error(error);
      await new Promise(resolve => setTimeout(resolve, 100));
    } while (Date.now() < end);
    throw Error(message);
  }

  function paisa(text) {
    const amount = text?.match(/৳([\d,]+(?:\.\d{1,2})?)(?=,?\s|$)/)?.[1];
    return amount ? Math.round(Number(amount.replaceAll(",", "")) * 100) : NaN;
  }

  function verifySummary() {
    if (!sameSeats(selected().map(el => el.dataset.seatId))) return false;
    const button = document.querySelector('button[aria-label^="Proceed to checkout with "], button[aria-label$="চেকআউটে এগিয়ে যান"]');
    if (!button || button.disabled) return false;
    if (paisa(button.ariaLabel) !== match.total) throw Error("The ticket total changed. Check the seat map.");
    return button;
  }

  function confirmation() {
    if (location.pathname !== "/checkout") return;
    const record = JSON.parse(sessionStorage.getItem("tenant-direct-checkout"));
    if (record?.showId === match.showId && sameSeats(record.seatIds) && record.lockTicketId &&
        Date.parse(record.holdExpiresAt) > Date.now()) return Date.parse(record.holdExpiresAt);
  }

  try {
    if (location.pathname === seatPath) {
      if (!await waitForMap()) return;
      const format = document.querySelector('[data-testid="show-format-badge"]')?.dataset.format;
      if (match.format && format !== match.format)
        throw Error(`Could not confirm the ${match.format} format. Check the booking tab.`);
      if (selected().length) throw Error("Seats were already selected. Check the booking tab.");
      for (const seat of match.seats) {
        const button = byId(seat.id);
        if (button.dataset.seatState !== "available" || button.disabled || button.ariaDisabled === "true")
          return await send("stale");
        if (paisa(button.ariaLabel) !== seat.price) throw Error("Seat price changed. Check the seat map.");
      }
      if (await send("begin") !== true) return;
      if (queueStatus()) throw Error("The waiting room reopened. Check the booking tab.");
      for (const seat of match.seats) {
        if (stopped || location.pathname !== seatPath) return;
        const button = byId(seat.id);
        // Paired seats may be selected together by the site.
        if (button?.dataset.seatState === "selected") continue;
        if (button?.dataset.seatState !== "available") throw Error("Availability changed during selection.");
        button.click();
        await waitFor(() => byId(seat.id)?.dataset.seatState === "selected", 2500, "Seat selection failed.");
      }
      const proceed = await waitFor(verifySummary, 5000, "Could not verify the selected seats and price.");
      if (problem()) throw Error(problem());
      if (stopped || location.pathname !== seatPath) return;
      // Do not wait for audio or a checkout redirect to signal the verified selection.
      send("selected").catch(console.error);
      proceed.click();
    }
    const expires = await waitFor(confirmation, 30000,
      "Hold unconfirmed. Check the booking tab for sign-in or verification.");
    await send("held", { expires });
  } catch (error) {
    if (!stopped) await send("attention", { message: error.message });
  }
})();
