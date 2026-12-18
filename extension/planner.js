export const periods = ["Morning", "Noon", "Afternoon", "Evening"];
export const seatChoices = {
  center: "Middle row · center seats",
  lastCenter: "Last row · center seats",
  rowCenter: "Center seats · any row",
  nearby: "Near the center",
  middle: "Middle row · any seats",
  last: "Last row · any seats",
  frontCenter: "Front row · center seats",
  aisle: "Next to an aisle",
  any: "Any seats together"
};
export const choicesFor = plan => plan.positions ?? ["center"];

export function orderedHalls(venues) {
  return venues.flatMap(venue => venue.halls.map(hall => ({ venue, hall })))
    .sort((a, b) => (a.hall.priority ?? 0) - (b.hall.priority ?? 0));
}

export const org = "0ab00001-0000-0000-0000-000000000001";
export const validId = id => typeof id === "string" && /^[a-f0-9-]{36}$/i.test(id);

export function movieSlug(url) {
  if (!url) return null;
  const movie = new URL(url);
  return movie.origin === "https://starcineplex.com"
    ? movie.pathname.match(/^\/movies\/([a-z0-9_-]+)\/?$/i)?.[1] ?? null
    : null;
}

export function today(now = Date.now()) {
  return new Date(now + 6 * 3600000).toISOString().slice(0, 10);
}

export function validate(plan) {
  if (!validId(plan.movie.id) || !plan.movie.title) throw Error("Open a Star Cineplex movie first.");
  if (plan.date && (!/^\d{4}-\d\d-\d\d$/.test(plan.date) || plan.date < today() ||
    !Number.isFinite(Date.parse(plan.date)) || new Date(plan.date).toISOString().slice(0, 10) !== plan.date))
    throw Error("Choose today or a future date in Bangladesh.");
  if (!plan.periods.length || !plan.periods.every(p => periods.includes(p)))
    throw Error("Pick at least one showtime.");
  if (!["all", "2D", "3D"].includes(plan.format ?? "all"))
    throw Error("Choose all formats, 2D or 3D.");
  if (!plan.venues.length || !plan.venues.every(v => validId(v.id) && v.halls.length && v.halls.every(h => validId(h.id))))
    throw Error("Choose at least one theater and hall.");
  const halls = orderedHalls(plan.venues);
  if (new Set(halls.map(({ hall }) => hall.id)).size !== halls.length ||
      (halls.some(({ hall }) => hall.priority !== undefined) &&
       halls.some(({ hall }, index) => hall.priority !== index + 1)))
    throw Error("Select each hall once in priority order.");
  const choices = choicesFor(plan);
  if (!Array.isArray(choices) || !choices.length || choices.length !== new Set(choices).size ||
      !choices.every(key => Object.hasOwn(seatChoices, key)) ||
      (choices.includes("any") && choices.at(-1) !== "any"))
    throw Error("Choose at least one valid seat preference. Any seats together must come last.");
  if (!Number.isInteger(plan.count) || plan.count < 1 || plan.count > 10)
    throw Error("Choose between 1 and 10 seats.");
  if (!Number.isSafeInteger(plan.budget) || plan.budget < 1) throw Error("Enter your total ticket budget.");
}

export function candidates(shows, plan, now = Date.now()) {
  const result = [];
  for (const show of shows) {
    if (show.movieId !== plan.movie.id || show.ownerOrgId !== org || !validId(show.id)) continue;
    if (plan.format && plan.format !== "all" && show.format !== plan.format) continue;
    if (plan.date && plan.date !== show.date) continue;
    if (!/^\d\d:\d\d$/.test(show.time) || !/^\d{4}-\d\d-\d\d$/.test(show.date)) continue;
    const start = Date.parse(`${show.date}T${show.time}:00+06:00`);
    if (!(start > now + (show.effectiveOnlineSalesCutoffMinutes ?? 0) * 60000)) continue;
    const hour = Number(show.time.slice(0, 2));
    const period = periods[hour < 12 ? 0 : hour < 15 ? 1 : hour < 18 ? 2 : 3];
    if (!plan.periods.includes(period)) continue;
    if (!["Selling", "Scheduled", "Published"].includes(show.status) || show.availableSeats < plan.count ||
        !["Both", "Online"].includes(show.effectiveSalesChannel ?? show.salesChannel ?? "Both")) continue;
    const venue = plan.venues.find(v => v.id === show.venueId);
    const hall = venue?.halls.find(h => h.id === show.hallId);
    if (!hall || !Array.isArray(show.pricing)) continue;
    const prices = show.pricing.map(p => p.price).filter(p => Number.isSafeInteger(p) && p > 0);
    const minTotal = Math.min(...prices) * plan.count;
    if (minTotal > plan.budget) continue;
    result.push({ show, venue, hall, start, minTotal, hallRank: hall.priority ?? 0 });
  }
  return result.sort((a, b) => a.show.date.localeCompare(b.show.date) ||
    a.minTotal - b.minTotal || a.hallRank - b.hallRank || a.start - b.start ||
    plan.venues.indexOf(a.venue) - plan.venues.indexOf(b.venue) ||
    a.venue.halls.indexOf(a.hall) - b.venue.halls.indexOf(b.hall));
}

function partners(map) {
  const pairs = map.aisleLayout?.coupleSeats ?? map.coupleSeats ?? [];
  const result = new Map();
  for (const pair of pairs.pairs ?? pairs) {
    const [first, second] = pair.seats ?? pair;
    result.set(first, second);
    result.set(second, first);
  }
  return result;
}

// Rank against the physical layout before checking stock. Sold seats never shift the center.
export function selectSeats(show, map, plan) {
  if (map.showId !== show.id || !Array.isArray(map.seats)) throw Error("Unexpected seat map.");
  if (!map.onlineSalesOpen || map.salesWindowOpen === false || !map.seats.length ||
      !["Online", "Both"].includes(map.salesChannel ?? "Both")) return null;
  const prices = new Map(show.pricing.map(p => [p.category.toLowerCase(), p.price]));
  const aisles = new Set(map.aisleLayout?.aisleAfterColumns ?? []);
  const pairs = partners(map);
  const columns = map.seats.map(s => s.column);
  const left = Math.min(...columns);
  const right = Math.max(...columns);
  const center = (left + right) / 2;
  // The site renders rows in the order they first appear in the availability response.
  const rows = [...new Set(map.seats.map(s => s.row))];
  const middle = (rows.length - 1) / 2;
  const choices = choicesFor(plan);
  const options = [];
  for (const [index, row] of rows.entries()) {
    const vertical = Math.abs(index - middle);
    const seats = map.seats.filter(s => s.row === row).sort((a, b) => a.column - b.column);
    const blocks = [];
    const gapAfter = i => i >= 0 && i + 1 < seats.length &&
      (seats[i].column + 1 !== seats[i + 1].column || aisles.has(seats[i].column));
    for (let i = 0; i + plan.count <= seats.length; i++) {
      const block = seats.slice(i, i + plan.count);
      if (block.some((_, j) => j && gapAfter(i + j - 1))) continue;
      const horizontal = Math.abs((block[0].column + block.at(-1).column) / 2 - center);
      const aisle = gapAfter(i - 1) || gapAfter(i + plan.count - 1);
      blocks.push({ block, horizontal, aisle });
    }
    const nearest = Math.min(...blocks.map(b => b.horizontal));
    for (const { block, horizontal, aisle } of blocks) {
      const centered = horizontal === nearest;
      const matches = {
        center: vertical <= 0.5 && centered,
        lastCenter: index === rows.length - 1 && centered,
        rowCenter: centered,
        nearby: vertical <= rows.length / 4 && horizontal <= (right - left + 1) / 4,
        middle: vertical <= 0.5,
        last: index === rows.length - 1,
        frontCenter: index === 0 && centered,
        aisle,
        any: true
      };
      const rank = choices.findIndex(key => matches[key]);
      if (rank < 0) continue;
      if (block.some(s => s.status !== "Available" || s.disabled || s.onlineLocked ||
        s.onlineHold || s.wheelchair || !s.seatId || !Number.isInteger(s.column))) continue;
      if (block.some(s => pairs.has(s.seatId) && !block.some(t => t.seatId === pairs.get(s.seatId)))) continue;
      const seats = block.map(s => ({
        id: s.seatId, label: s.label || s.seatId, price: prices.get(s.category?.toLowerCase())
      }));
      if (seats.some(s => !Number.isSafeInteger(s.price) || s.price <= 0)) continue;
      const total = seats.reduce((sum, s) => sum + s.price, 0);
      if (total <= plan.budget) options.push({ seats, total, rank, distance: Math.hypot(horizontal, vertical) });
    }
  }
  if (!options.length) return null;
  options.sort((a, b) => a.total - b.total || a.rank - b.rank || a.distance - b.distance);
  const { seats, total, rank } = options[0];
  return { seats, total, position: choices[rank] };
}
