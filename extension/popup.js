import { catalog } from "./api.js";
import { choicesFor, movieSlug, orderedHalls, seatChoices, today, validate } from "./planner.js";

const $ = id => document.getElementById(id);
const times = [...document.querySelectorAll("#periods input")];
const view = name => {
  for (const id of ["plan", "empty", "progress"]) $(id).hidden = name !== id;
};
const prettyDate = date => date ? new Date(date + "T00:00:00+06:00")
  .toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Dhaka" })
  : "Earliest available";
const clock = ms => new Date(ms).toLocaleTimeString("en-GB", { timeZone: "Asia/Dhaka", hour: "2-digit", minute: "2-digit" });
const money = paisa => "৳" + (paisa / 100).toLocaleString("en-IN");
const showTime = show => [prettyDate(show.date), show.time, show.format].filter(Boolean).join(" · ");
let movie, venues, watch;
let queueTimer;
let chosen = [];
let positions = ["center"];
let slug;

function showChoices(element, choices) {
  const names = choices.map(key => seatChoices[key]);
  element.textContent = names[0] + (names.length > 1 ? ` +${names.length - 1}` : "");
  element.title = names.map((name, i) => `${i + 1}. ${name}`).join("\n");
}

function editChoices(activeWatch) {
  const selected = [...(activeWatch ? choicesFor(activeWatch.plan) : positions)];
  const save = $("saveSeats");
  const list = $("choices");
  list.replaceChildren();
  $("positionError").hidden = true;
  function refresh() {
    for (const box of list.querySelectorAll("input")) {
      const rank = selected.indexOf(box.value);
      box.checked = rank >= 0;
      box.nextElementSibling.textContent = rank >= 0 ? rank + 1 : "";
    }
    save.disabled = !selected.length;
    save.textContent = activeWatch ? "Apply & check now" : `Done · ${selected.length} selected`;
  }
  for (const [key, title] of Object.entries(seatChoices)) {
    const label = document.createElement("label");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.value = key;
    box.onchange = () => {
      if (!box.checked) selected.splice(selected.indexOf(key), 1);
      else if (selected.at(-1) === "any") selected.splice(-1, 0, key);
      else selected.push(key);
      refresh();
    };
    label.append(box, title, document.createElement("span"));
    list.append(label);
  }
  save.onclick = async () => {
    if (activeWatch) {
      save.disabled = true;
      try {
        const result = await chrome.runtime.sendMessage({ type: "positions", id: activeWatch.id, positions: selected });
        if (result?.error) throw Error(result.error);
      } catch (error) {
        $("positionError").textContent = error.message;
        $("positionError").hidden = false;
        save.disabled = false;
        return;
      }
    } else {
      positions = selected;
      showChoices($("placementLabel"), positions);
      changed();
    }
    $("positions").close();
  };
  refresh();
  $("positions").showModal();
}

async function showQueue(value) {
  const detail = await chrome.tabs.sendMessage(value.tabId, { type: "queue", id: value.id }).catch(() => null);
  if (value === watch && detail) $("message").textContent = detail;
}

function status(value) {
  watch = value;
  const { plan, phase, message, checked, match, alternative } = watch;
  const waiting = phase === "booking" && watch.waiting;
  const active = ["watching", "booking"].includes(phase);
  const expired = phase === "held" && watch.expires <= Date.now();
  $("movie").textContent = plan.movie.title;
  $("phase").textContent = expired ? "Check your tickets" : {
    watching: "Watching for seats", booking: waiting ? "Waiting room" : "Reserving seats", held: "Seats held", attention: "Action needed"
  }[phase];
  $("checked").textContent = checked ? `Checked ${clock(checked)} · Dhaka` : "";
  $("message").textContent = expired ? "The original hold time has passed. Confirm your booking on Star Cineplex." : message;
  clearInterval(queueTimer);
  if (waiting) {
    showQueue(value);
    queueTimer = setInterval(() => showQueue(value), 1000);
  }
  $("editPositions").hidden = phase !== "watching";
  $("editVenues").hidden = phase !== "watching";
  if (phase !== "watching") {
    $("positions").close();
    $("theaters").close();
  }
  showVenues($("activeVenues"), plan.venues);
  showChoices($("activePositions"), choicesFor(plan));
  $("alternative").hidden = phase !== "watching" || !alternative;
  if (alternative) {
    $("alternative").textContent = `Outside your choices · ${alternative.venue} · ${alternative.hall}\n${showTime(alternative)} · ${alternative.seats.map(s => s.label).join(", ")} · ${money(alternative.total)}`;
  }
  const rows = match ? [
    ["Show", showTime(match)], ["Theater", `${match.venue}\n${match.hall}`],
    [waiting ? "Target seats" : "Seats", match.seats.map(s => s.label).join(", ")], ["Ticket total", money(match.total)]
  ] : [
    ["Date", prettyDate(plan.date)], ["Format", !plan.format || plan.format === "all" ? "All formats" : plan.format],
    ["Showtime", plan.periods.join(", ")],
    ["Halls", $("activeVenues").title],
    ["Seats together", plan.count], ["Total budget", money(plan.budget)]
  ];
  if (match?.position) rows.push(["Preference", seatChoices[match.position]]);
  if (phase === "held" && !expired) rows.push(["Hold until", clock(watch.expires) + " · Dhaka"]);
  $("summary").replaceChildren();
  for (const [label, text] of rows) {
    const row = document.createElement("div");
    const term = document.createElement("dt");
    const value = document.createElement("dd");
    term.textContent = label;
    value.textContent = text;
    row.append(term, value);
    $("summary").append(row);
  }
  $("manage").textContent = active ? "Stop watching" : "Set up another watch";
  $("manage").classList.toggle("stop", active);
  $("hint").textContent = waiting ? "Keep the booking tab open. Seats and prices will be checked again when Star Cineplex lets you in."
    : phase === "watching"
    ? alternative ? "Change seat preferences to allow more seats. The next check will use live availability."
      : "Checking at the start of each minute. Keep your browser open and stay signed in to Star Cineplex."
    : "Manage holds and payment on Star Cineplex. Stopping the watch does not release a hold.";
  view("progress");
}

function showDate() {
  const date = $("date").value;
  $("dateLabel").textContent = date ? prettyDate(date) : "Pick a date";
  $("earliest").setAttribute("aria-pressed", String(!date));
  $("date").parentElement.classList.toggle("chosen", !!date);
}

function count(value) {
  $("count").value = value;
  $("less").disabled = value <= 1;
  $("more").disabled = value >= 10;
}

function showVenues(element, selection) {
  const halls = orderedHalls(selection);
  element.title = halls.map(({ venue, hall }) =>
    `${hall.priority ? hall.priority + ". " : ""}${venue.name} · ${hall.name}`).join("\n");
  if (!halls.length) {
    element.textContent = "Choose theaters and halls";
    return;
  }
  const { venue, hall } = halls[0];
  const first = `${venue.name.split(",")[0]} · ${hall.name}`;
  element.textContent = first + (halls.length > 1 ? ` +${halls.length - 1}` : "");
}

function rankedVenues(ids) {
  const available = new Set(venues.flatMap(v => v.halls.map(h => h.id)));
  const order = ids.filter(id => available.has(id));
  return venues.map(v => ({
    ...v, halls: v.halls.filter(h => order.includes(h.id))
      .map(h => ({ ...h, priority: order.indexOf(h.id) + 1 }))
  })).filter(v => v.halls.length);
}

async function selectBranches(activeWatch) {
  const dialog = $("theaters");
  const list = $("branches");
  const priority = $("priorityList");
  const save = $("done");
  const order = orderedHalls(activeWatch ? activeWatch.plan.venues : chosen).map(({ hall }) => hall.id);
  const error = $("venueError");
  error.hidden = true;
  list.textContent = "Loading halls…";
  save.disabled = true;
  $("rankHalls").disabled = true;
  function switchView(ranking) {
    list.hidden = ranking;
    priority.hidden = !ranking;
    $("browseHalls").setAttribute("aria-pressed", String(!ranking));
    $("rankHalls").setAttribute("aria-pressed", String(ranking));
    if (ranking) renderOrder();
  }
  switchView(false);
  dialog.showModal();
  try {
    if (!venues) ({ venues } = await catalog(activeWatch.plan.movie.slug));
  } catch {
    list.textContent = "Couldn’t load the halls. Check your connection and reopen this list.";
    return;
  }
  if (!dialog.open) return;
  const byId = new Map(orderedHalls(venues).map(item => [item.hall.id, item]));
  const selected = order.filter(id => byId.has(id));

  function renderOrder() {
    priority.replaceChildren();
    selected.forEach((id, index) => {
      const { venue, hall } = byId.get(id);
      const row = document.createElement("li");
      const number = document.createElement("b");
      number.textContent = index + 1;
      const label = document.createElement("strong");
      const subtitle = document.createElement("small");
      subtitle.textContent = venue.name;
      label.append(hall.name, subtitle);
      row.append(number, label);
      for (const direction of [-1, 1]) {
        const move = document.createElement("button");
        const target = index + direction;
        move.disabled = target < 0 || target >= selected.length;
        move.textContent = direction < 0 ? "↑" : "↓";
        move.setAttribute("aria-label", `Move ${venue.name} ${hall.name} ${direction < 0 ? "up" : "down"}`);
        move.onclick = () => {
          [selected[index], selected[target]] = [selected[target], selected[index]];
          refresh();
          const moved = priority.children[target];
          const button = moved.querySelector(direction < 0 ? "button:first-of-type" : "button:last-of-type");
          (button.disabled ? moved.querySelector("button:not(:disabled)") : button).focus();
        };
        row.append(move);
      }
      priority.append(row);
    });
  }

  function refresh() {
    for (const branch of list.children) {
      const all = branch.querySelector("input");
      const boxes = [...branch.querySelectorAll(".hall input")];
      for (const box of boxes) {
        const rank = selected.indexOf(box.value);
        box.checked = rank >= 0;
        box.nextElementSibling.firstElementChild.textContent = box.checked ? rank + 1 : "";
      }
      all.checked = boxes.every(box => box.checked);
      all.indeterminate = !all.checked && boxes.some(box => box.checked);
    }
    $("rankHalls").disabled = !selected.length;
    $("rankHalls").textContent = `Priority order (${selected.length})`;
    save.disabled = !selected.length;
    save.textContent = activeWatch ? "Apply & check now" :
      `Done · ${selected.length} hall${selected.length === 1 ? "" : "s"}`;
    if (!priority.hidden) renderOrder();
  }

  function toggle(halls, checked) {
    for (const hall of halls) {
      const index = selected.indexOf(hall.id);
      if (checked && index < 0) selected.push(hall.id);
      if (!checked && index >= 0) selected.splice(index, 1);
    }
    refresh();
  }

  list.replaceChildren();
  for (const venue of venues) {
    const branch = document.createElement("div");
    branch.className = "branch";
    const name = document.createElement("label");
    const all = document.createElement("input");
    all.type = "checkbox";
    all.onchange = () => toggle(venue.halls, all.checked);
    name.append(all, venue.name);
    const halls = document.createElement("div");
    halls.className = "halls";
    for (const hall of venue.halls) {
      const label = document.createElement("label");
      label.className = "hall";
      const box = document.createElement("input");
      box.type = "checkbox";
      box.value = hall.id;
      box.onchange = () => toggle([hall], box.checked);
      const tag = document.createElement("span");
      tag.append(document.createElement("b"), hall.tier && !hall.name.toLowerCase().includes(hall.tier.toLowerCase())
        ? `${hall.name} · ${hall.tier}` : hall.name);
      label.append(box, tag);
      halls.append(label);
    }
    branch.append(name, halls);
    list.append(branch);
  }
  $("browseHalls").onclick = () => switchView(false);
  $("rankHalls").onclick = () => switchView(true);
  save.onclick = async () => {
    const selection = rankedVenues(selected);
    if (activeWatch) {
      save.disabled = true;
      try {
        const result = await chrome.runtime.sendMessage({ type: "venues", id: activeWatch.id, venues: selection });
        if (result?.error) throw Error(result.error);
      } catch (cause) {
        error.textContent = cause.message;
        error.hidden = false;
        save.disabled = false;
        return;
      }
    } else {
      chosen = selection;
      showVenues($("chosen"), chosen);
      changed();
    }
    dialog.close();
  };
  refresh();
  list.scrollTop = 0;
}

function draft() {
  return { movie, format: $("plan").elements.format.value, periods: times.filter(box => box.checked).map(box => box.value),
    venues: chosen, date: $("date").value, count: Number($("count").value), positions,
    budget: Math.round(Number($("budget").value) * 100) };
}

function changed() {
  $("error").hidden = true;
  chrome.storage.local.set({ draft: draft() });
}

async function setup() {
  $("movie").textContent = "Loading movie…";
  if (!slug) {
    $("movie").textContent = "Choose a movie";
    $("reason").textContent = "Open a movie on Star Cineplex, then open Center Seat to set your preferences.";
    $("retry").textContent = "Browse movies";
    return view("empty");
  }
  try {
    const { draft: saved } = await chrome.storage.local.get("draft");
    ({ movie, venues } = await catalog(slug));
    $("movie").textContent = movie.title;
    $("date").min = today();
    $("date").value = saved?.movie.slug === slug && saved.date >= today() ? saved.date : "";
    $("plan").elements.format.value = saved?.movie.slug === slug ? saved.format ?? "all" : "all";
    showDate();
    count(saved?.count ?? 2);
    positions = saved?.movie.slug === slug ? choicesFor(saved) : ["center"];
    showChoices($("placementLabel"), positions);
    $("budget").value = saved?.budget ? saved.budget / 100 : "";
    for (const box of times) box.checked = saved?.periods.includes(box.value) ?? false;
    chosen = rankedVenues(orderedHalls(saved?.venues ?? []).map(({ hall }) => hall.id));
    showVenues($("chosen"), chosen);
    view("plan");
  } catch (error) {
    $("movie").textContent = "Couldn’t load movie";
    $("reason").textContent = `${error.message} Check your connection and try again.`;
    $("retry").textContent = "Try again";
    view("empty");
  }
}

$("less").onclick = () => { count(Number($("count").value) - 1); changed(); };
$("more").onclick = () => { count(Number($("count").value) + 1); changed(); };
$("earliest").onclick = () => { $("date").value = ""; showDate(); changed(); };
$("date").oninput = showDate;
$("plan").oninput = changed;
$("pick").onclick = () => selectBranches(null);
$("editVenues").onclick = () => selectBranches(watch);
$("cancel").onclick = () => $("theaters").close();
$("plan").onsubmit = async event => {
  event.preventDefault();
  $("start").disabled = true;
  try {
    const plan = draft();
    validate(plan);
    const result = await chrome.runtime.sendMessage({ type: "start", plan });
    if (result?.error) throw Error(result.error);
  } catch (error) {
    $("error").textContent = error.message;
    $("error").hidden = false;
  } finally {
    $("start").disabled = false;
  }
};
$("sound").onclick = async () => {
  const result = await chrome.runtime.sendMessage({ type: "test" });
  if (result !== true) $("sound").textContent = "Sound unavailable";
};
$("retry").onclick = () => slug ? setup() : chrome.tabs.create({ url: "https://starcineplex.com/movies" });
$("placement").onclick = () => editChoices(null);
$("editPositions").onclick = () => editChoices(watch);
$("cancelSeats").onclick = () => $("positions").close();
$("manage").onclick = async () => {
  slug ||= watch.plan.movie.slug;
  if (["booking", "watching"].includes(watch.phase)) {
    await chrome.runtime.sendMessage({ type: "stop", id: watch.id });
  } else {
    await setup();
  }
};

const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
slug = movieSlug(tab?.url);
({ watch } = await chrome.storage.local.get("watch"));
chrome.storage.onChanged.addListener(changes => {
  const next = changes.watch?.newValue;
  if (!next) return;
  if (next.phase === "stopped") {
    clearInterval(queueTimer);
    setup();
  }
  else status(next);
});
if (watch && watch.phase !== "stopped" && (["watching", "booking"].includes(watch.phase) ||
    !slug || watch.plan.movie.slug === slug)) status(watch);
else setup();
