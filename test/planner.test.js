import test from "node:test";
import assert from "node:assert/strict";
import { candidates, selectSeats, movieSlug, org, periods, today, validate } from "../extension/planner.js";
import { findMatch } from "../extension/api.js";

const id = n => "00000000-0000-0000-0000-" + String(n).padStart(12, "0");
const movie = { id: id(1), title: "Test movie" };
const plan = {
  movie, date: "", count: 2, budget: 100000, periods,
  venues: [{ id: id(2), halls: [{ id: id(3) }] }, { id: id(4), halls: [{ id: id(5) }] }]
};
const show = {
  id: id(6), movieId: movie.id, venueId: id(2), hallId: id(3), ownerOrgId: org,
  date: "2099-01-03", time: "18:00", status: "Selling", availableSeats: 10, effectiveSalesChannel: "Both",
  pricing: [{ category: "Premium", price: 50000 }]
};
const now = Date.parse("2099-01-02T17:59:00Z");
const choose = (shows, changes = {}) => candidates(shows, { ...plan, ...changes }, now).map(item => item.show);
function layout(rows = "ABC", columns = [1, 2, 3, 4, 5, 6]) {
  return {
    showId: show.id, onlineSalesOpen: true, salesWindowOpen: true,
    seats: [...rows].flatMap(row => columns.map(column => ({
      seatId: row + column, label: row + column, row, column, status: "Available", category: "premium"
    })))
  };
}
const pick = (map, changes) => selectSeats(show, map, { ...plan, ...changes })?.seats.map(s => s.id) ?? null;

test("movie detection is restricted to Star Cineplex movie pages", () => {
  assert.equal(movieSlug("https://starcineplex.com/movies/dune-part-three/?lang=en"), "dune-part-three");
  for (const invalid of [undefined, "https://starcineplex.com/movies", "https://other.org/movies/test",
    "https://starcineplex.com/shows/123/seats", "http://starcineplex.com/movies/test"]) assert.equal(movieSlug(invalid), null);
});

test("plans require a real date, party size, total budget, time and hall", () => {
  assert.doesNotThrow(() => validate(plan));
  for (const data of [{ count: 0 }, { count: 11 }, { count: 1.5 }, { budget: 0 }, { budget: Infinity },
    { date: "2099-02-30" }, { date: "2000-01-01" }, { periods: [] }, { venues: [] },
    { venues: [{ id: id(2), halls: [] }] }]) assert.throws(() => validate({ ...plan, ...data }));
});

test("time periods use Dhaka wall time with explicit boundaries", () => {
  assert.equal(today(now), "2099-01-02");
  assert.equal(today(now + 60000), "2099-01-03");
  const shows = ["11:59", "12:00", "14:59", "15:00", "17:59", "18:00", "23:30"].map(time => ({ ...show, time }));
  assert.deepEqual(periods.map(period => choose(shows, { periods: [period] }).map(s => s.time)),
    [["11:59"], ["12:00", "14:59"], ["15:00", "17:59"], ["18:00", "23:30"]]);
  assert.deepEqual(choose([{ ...show, time: "00:45", effectiveOnlineSalesCutoffMinutes: 60 }]), []);
});

test("earliest eligible show wins unless a specific date was chosen", () => {
  const early = { ...show, time: "12:00" };
  const late = { ...show, date: "2099-01-04" };
  assert.deepEqual(choose([late, show, early]), [early, show, late]);
  assert.deepEqual(choose([early, late, show], { date: late.date }), [late]);
  assert.deepEqual(choose([early], { date: late.date }), []);
});

test("format applies to each showing, with all formats for older watches", () => {
  const flat = { ...show, format: "2D" };
  const depth = { ...show, format: "3D" };
  for (const format of ["2D", "3D", "all"]) assert.doesNotThrow(() => validate({ ...plan, format }));
  assert.throws(() => validate({ ...plan, format: "invalid" }), /format/);
  const shows = [flat, depth, show];
  assert.deepEqual(choose(shows), shows);
  assert.deepEqual(choose(shows, { format: "all" }), shows);
  assert.deepEqual(choose(shows, { format: "2D" }), [flat]);
  assert.deepEqual(choose(shows, { format: "3D" }), [depth]);
});

test("a cheaper wrong format is never scanned or suggested", async t => {
  const wrong = { ...show, id: id(9), format: "2D", pricing: [{ category: "premium", price: 20000 }] };
  const map = layout();
  map.seats.find(s => s.seatId === "B3").status = "Booked";
  t.mock.method(globalThis, "fetch", async url => {
    if (url.endsWith("/availability")) {
      assert.ok(url.includes(show.id));
      return Response.json(map);
    }
    return Response.json([wrong, { ...show, format: "3D" }]);
  });
  const request = { ...plan, format: "3D" };
  const strict = await findMatch(request);
  assert.equal(strict.match, null);
  assert.equal(strict.alternative.format, "3D");
  assert.equal((await findMatch({ ...request, positions: ["any"] })).match.format, "3D");
});

test("pending sales report the earliest opening and allow an already open show", async t => {
  const later = { ...show, id: id(9), time: "19:00" };
  const pending = { showId: show.id, salesWindowOpen: false, salesOpenAtUtc: "2099-01-02T10:00:00Z" };
  const first = { ...pending, showId: later.id, salesOpenAtUtc: "2099-01-02T07:00:00Z" };
  const queue = [[show, later], pending, first, [show, later], pending, { ...layout(), showId: later.id }];
  t.mock.method(globalThis, "fetch", async () => Response.json(queue.shift()));
  const closed = await findMatch(plan);
  assert.equal(closed.match, null);
  assert.equal(closed.maps, 0);
  assert.equal(closed.opensAt, Date.parse(first.salesOpenAtUtc));
  assert.equal((await findMatch(plan)).match.showId, later.id);
});

test("shows must match movie, organization, theater and its own hall, sale channel, quantity and budget", () => {
  const other = { ...show, venueId: id(4), hallId: id(5) };
  const excluded = [{ movieId: id(8) }, { ownerOrgId: id(9) }, { hallId: id(5) }, { venueId: id(4) },
    { status: "Cancelled" }, { availableSeats: 1 }, { effectiveSalesChannel: "Counter" },
    { pricing: [{ price: 50001 }] }, { date: "2099-01-02" }];
  assert.deepEqual(choose([other, ...excluded.map(fields => ({ ...show, ...fields })), show]), [show, other]);
});

test("center seats use physical columns, including sold seats, gaps and reverse numbering", () => {
  const map = layout("CBA", [6, 5, 4, 3, 2, 1]);
  map.seats.forEach(s => { s.seatId = s.row + (7 - s.column); });
  assert.deepEqual(pick(map), ["B4", "B3"]);
  map.seats.find(s => s.seatId === "B4").status = "Booked";
  assert.equal(pick(map), null);
  assert.deepEqual(pick(layout("ABC", [1, 2, 3, 6, 7, 8])), ["B2", "B3"]);
  assert.equal(pick(layout("ABC", [1, 2, 3, 6, 7, 8]), { count: 4 }), null);
});

test("equally central groups and middle rows are considered, never the outside rows", () => {
  const map = layout("ABCD");
  map.seats.find(s => s.seatId === "B4").onlineLocked = true;
  assert.deepEqual(pick(map), ["C3", "C4"]);
  map.seats.find(s => s.seatId === "C4").onlineHold = true;
  assert.equal(pick(map), null);
  assert.deepEqual(pick(map, { count: 1 }), ["B3"]);
  const odd = layout("ABC", [1,2,3,4,5]);
  odd.seats.find(s => s.seatId === "B2").status = "Locked";
  assert.deepEqual(pick(odd), ["B3", "B4"]);
});

test("no aisle crossings, wheelchair spaces, partial pairs, closed maps or unknown prices", () => {
  const map = layout();
  map.aisleLayout = { aisleAfterColumns: [3] };
  assert.deepEqual(pick(map), ["B2", "B3"]);
  map.aisleLayout = { coupleSeats: { pairs: [["B3", "B4"]] } };
  assert.deepEqual(pick(map), ["B3", "B4"]);
  assert.equal(pick(map, { count: 1 }), null);
  for (const field of ["onlineSalesOpen", "salesWindowOpen"]) assert.equal(pick({ ...map, [field]: false }), null);
  assert.equal(pick({ ...map, salesChannel: "Counter" }), null);
  const center = map.seats.find(s => s.seatId === "B3");
  center.wheelchair = true;
  assert.equal(pick(map), null);
  center.wheelchair = false;
  center.category = "unknown";
  assert.equal(pick(map), null);
  assert.throws(() => pick({ ...map, showId: id(42) }));
});

test("budget covers the entire group down to the paisa", () => {
  assert.equal(pick(layout(), { budget: 99999 }), null);
  assert.equal(selectSeats(show, layout(), plan).total, 100000);
  const map = layout();
  map.seats.find(s => s.seatId === "B4").category = "vip";
  const mixed = { ...show, pricing: [...show.pricing, { category: "vip", price: 70050 }] };
  assert.equal(selectSeats(mixed, map, plan), null);
  assert.equal(selectSeats(mixed, map, { ...plan, budget: 120050 }).total, 120050);
});

test("a blocked early show falls through to the next eligible date and stops after one match", async t => {
  const early = layout();
  early.seats.find(s => s.seatId === "B3").status = "Booked";
  const later = { ...show, id: id(7), date: "2099-01-04" };
  const last = { ...later, id: id(8), date: "2099-01-05" };
  const queue = [[last, later, show], early, { ...layout(), showId: later.id }];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.credentials, "omit");
    assert.equal(options.cache, "no-store");
    assert.match(url, /^https:\/\/api\.kichole\.com\/inventory\/api\/shows/);
    return Response.json(queue.shift());
  });
  assert.equal((await findMatch(plan)).match.showId, later.id);
  assert.equal(queue.length, 0);
});

test("disappearing shows are skipped but a service error is never reported as sold out", async t => {
  const later = { ...show, id: id(9), time: "19:00" };
  const queue = [Response.json([show, later]), new Response(null, { status: 404 }),
    Response.json({ ...layout(), showId: later.id }), new Response(null, { status: 503 })];
  t.mock.method(globalThis, "fetch", async () => queue.shift());
  assert.equal((await findMatch(plan)).match.showId, later.id);
  await assert.rejects(findMatch(plan), /503/);
});

test("three tickets can use the closest central group only with nearby seats enabled", async t => {
  const map = layout("ABCDEFGHJKLMNPQ", Array.from({ length: 24 }, (_, i) => i + 1));
  for (const seat of map.seats) {
    const adjacent = seat.row === "F" && [9, 10, 11].includes(seat.column);
    const farther = seat.row === "G" && [7, 8, 9].includes(seat.column);
    const edge = seat.column <= 3 || seat.row === "A";
    if (!adjacent && !farther && !edge) seat.status = "Booked";
  }
  const request = { ...plan, count: 3, budget: 210000, periods: ["Morning"], date: show.date };
  const morning = { ...show, time: "10:50", availableSeats: 60 };
  t.mock.method(globalThis, "fetch", async url => Response.json(url.endsWith("/availability") ? map : [morning]));
  const strict = await findMatch(request);
  assert.equal(strict.match, null);
  assert.deepEqual(strict.alternative.seats.map(s => s.id), ["F9", "F10", "F11"]);
  const { match } = await findMatch({ ...request, positions: ["nearby"] });
  assert.deepEqual(match, strict.alternative);
  assert.equal(match.total, 150000);
  assert.equal(pick(map, { ...request, positions: ["nearby"], budget: 149999 }), null);
  for (const seat of map.seats) {
    if (seat.row === "F" || seat.row === "G") seat.onlineLocked = true;
  }
  assert.equal(pick(map, { ...request, positions: ["nearby"] }), null);
});

test("nearby seats still respect aisles and never split the group", () => {
  const map = layout("ABCDE", [1,2,3,4,5,6,7,8]);
  map.aisleLayout = { aisleAfterColumns: [4] };
  for (const seat of map.seats) {
    if (seat.row !== "B" || ![3,4,5].includes(seat.column)) seat.status = "Booked";
  }
  assert.equal(pick(map, { count: 3, positions: ["nearby"], budget: 210000 }), null);
});

test("seat choices are ordered, and any seats together is a fallback", () => {
  const map = layout("ABCDE");
  const choose = (...positions) => pick(map, { positions });
  assert.deepEqual(choose("lastCenter", "center"), ["E3", "E4"]);
  assert.deepEqual(choose("center", "lastCenter"), ["C3", "C4"]);
  assert.deepEqual(choose("frontCenter"), ["A3", "A4"]);
  map.seats.find(s => s.seatId === "C3").status = "Booked";
  assert.deepEqual(choose("center", "lastCenter"), ["E3", "E4"]);
  assert.deepEqual(choose("rowCenter"), ["B3", "B4"]);
  assert.deepEqual(choose("middle"), ["C4", "C5"]);
  map.seats.find(s => s.seatId === "E4").status = "Booked";
  assert.equal(choose("lastCenter"), null);
  assert.deepEqual(choose("last"), ["E2", "E3"]);
  assert.deepEqual(choose("center", "any"), ["B3", "B4"]);
  assert.throws(() => validate({ ...plan, positions: [] }));
  assert.throws(() => validate({ ...plan, positions: ["oops"] }));
  assert.throws(() => validate({ ...plan, positions: ["any", "last"] }));
});

test("aisle and any choices respect gaps, contiguity, availability and the budget", () => {
  const map = layout("ABCDE", [1,2,3,4,5,6,7,8,9,10]);
  map.aisleLayout = { aisleAfterColumns: [3,7] };
  assert.deepEqual(pick(map, { positions: ["aisle"] }), ["C4", "C5"]);
  for (const seat of map.seats) seat.status = ["A1", "A2", "B3", "B4"].includes(seat.seatId) ? "Available" : "Blocked";
  assert.equal(pick(map, { positions: ["aisle"] }), null);
  assert.deepEqual(pick(map, { positions: ["any"] }), ["A1", "A2"]);
  assert.equal(pick(map, { positions: ["any"], budget: 90000 }), null);
  assert.equal(pick(map, { positions: ["any"], count: 3, budget: 300000 }), null);
  assert.deepEqual(pick(layout("ABC", [1,2,3,6,7,8]), { positions: ["aisle"] }), ["B2", "B3"]);
});

test("seat priority is resolved across shows on the earliest matching day", async t => {
  const early = layout();
  early.seats.find(s => s.seatId === "B3").status = "Booked";
  const later = { ...show, id: id(7), time: "19:00" };
  const nextDay = { ...show, id: id(8), date: "2099-01-04" };
  const queue = [[show, later, nextDay], early, { ...layout(), showId: later.id },
    [show, nextDay], early];
  t.mock.method(globalThis, "fetch", async () => Response.json(queue.shift()));
  const request = { ...plan, positions: ["center", "lastCenter", "any"] };
  assert.equal((await findMatch(request)).match.showId, later.id);
  const { match } = await findMatch(request);
  assert.equal(match.showId, show.id);
  assert.equal(match.position, "lastCenter");
  assert.equal(queue.length, 0);
});

test("cheapest eligible group wins before seat rank, with pricier seats as a fallback", () => {
  const mixed = { ...show, pricing: [...show.pricing, { category: "regular", price: 35000 }] };
  const map = layout();
  for (const seat of map.seats) if (seat.row === "C") seat.category = "regular";
  const request = { ...plan, positions: ["center", "lastCenter"] };
  assert.equal(selectSeats(mixed, map, request).total, 70000);
  assert.equal(selectSeats(mixed, map, request).position, "lastCenter");
  assert.equal(selectSeats(mixed, map, plan).position, "center");
  map.seats.find(s => s.seatId === "C3").status = "Booked";
  assert.equal(selectSeats(mixed, map, request).total, 100000);
  assert.equal(selectSeats(mixed, map, { ...request, budget: 99999 }), null);
});

test("compare actual group totals, even when the lowest advertised tier is unavailable", async t => {
  const bargain = { ...show, id: id(10), time: "20:00", venueId: id(4), hallId: id(5),
    pricing: [{category: "regular", price: 25000}, {category: "premium", price: 55000}] };
  const earlier = { ...show, time: "17:00" };
  const nextDay = { ...bargain, id: id(11), date: "2099-01-04" };
  const cheapMap = { ...layout(), showId: bargain.id };
  for (const seat of cheapMap.seats) if (seat.row === "B") seat.category = "regular";
  const reads = [];
  t.mock.method(globalThis, "fetch", async url => {
    if (!url.endsWith("/availability")) return Response.json([earlier, bargain, nextDay]);
    const showId = url.split("/").at(-2);
    reads.push(showId);
    return Response.json(showId === bargain.id ? cheapMap : layout());
  });
  const request = { ...plan, positions: ["center", "any"], budget: 120000 };
  assert.equal((await findMatch(request)).match.total, 50000);
  assert.deepEqual(reads, [bargain.id]);
  for (const seat of cheapMap.seats) if (seat.row === "B") seat.status = "Booked";
  assert.equal((await findMatch(request)).match.showId, earlier.id);
  assert.deepEqual(reads, [bargain.id, bargain.id, earlier.id]);
});

test("a cheap advertised tier cannot hide a lower actual total at another show", async t => {
  const mixed = { ...show, pricing: [...show.pricing, {category: "regular", price: 30000}] };
  const cheaper = { ...show, id: id(12), time: "19:00", pricing: [{category: "premium", price: 42000}] };
  const queue = [[mixed, cheaper], layout(), { ...layout(), showId: cheaper.id }];
  t.mock.method(globalThis, "fetch", async () => Response.json(queue.shift()));
  const { match } = await findMatch(plan);
  assert.equal(match.total, 84000);
  assert.equal(match.showId, cheaper.id);
});

const rankedPlan = {
  ...plan,
  venues: [
    { id: id(2), halls: [{ id: id(3), priority: 3 }, { id: id(8), priority: 1 }] },
    { id: id(4), halls: [{ id: id(5), priority: 2 }] }
  ]
};

test("hall ranks interleave theaters, even when the first choice starts later", async t => {
  const first = { ...show, id: id(10), hallId: id(8), time: "20:00" };
  const second = { ...show, id: id(11), venueId: id(4), hallId: id(5), time: "19:00" };
  const listing = [show, second, first];
  assert.deepEqual(choose(listing, rankedPlan), [first, second, show]);
  const checked = [];
  t.mock.method(globalThis, "fetch", async url => {
    if (!url.endsWith("/availability")) return Response.json(listing);
    const showId = url.split("/").at(-2);
    checked.push(showId);
    return Response.json({ ...layout(), showId, onlineSalesOpen: showId !== first.id });
  });
  assert.equal((await findMatch(rankedPlan)).match.showId, second.id);
  assert.deepEqual(checked, [first.id, second.id]);
});

test("the cheapest actual total wins, then hall rank, then seat preference", async t => {
  const preferred = { ...show, id: id(10), hallId: id(8), time: "20:00" };
  const mixed = { ...show, pricing: [...show.pricing, { category: "regular", price: 30000 }] };
  const firstMap = { ...layout(), showId: preferred.id };
  firstMap.seats.find(s => s.seatId === "B3").status = "Booked";
  const otherMap = layout();
  t.mock.method(globalThis, "fetch", async url => {
    if (!url.endsWith("/availability")) return Response.json([mixed, preferred]);
    return Response.json(url.includes(preferred.id) ? firstMap : otherMap);
  });
  const request = { ...rankedPlan, positions: ["center", "lastCenter"] };
  const { match } = await findMatch(request);
  assert.equal(match.showId, preferred.id);
  assert.equal(match.position, "lastCenter");
  otherMap.seats.forEach(s => { s.category = "regular"; });
  assert.equal((await findMatch(request)).match.showId, mixed.id);
});

test("hall priorities are unique and complete, while older watches still work", () => {
  assert.doesNotThrow(() => validate(plan));
  assert.doesNotThrow(() => validate(rankedPlan));
  for (const value of [0, -1, 1.5, 1, 4, undefined]) {
    const invalid = structuredClone(rankedPlan);
    invalid.venues[1].halls[0].priority = value;
    assert.throws(() => validate(invalid), /hall/i);
  }
});
