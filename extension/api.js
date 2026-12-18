import { candidates, choicesFor, selectSeats, org, validId } from "./planner.js";

async function read(path, signal) {
  const timeout = AbortSignal.timeout(12000);
  const response = await fetch(`https://api.kichole.com/${path}`, {
    cache: "no-store", credentials: "omit", redirect: "error",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout
  });
  if (response.status === 404 && path.endsWith("/availability")) return null;
  if (!response.ok) throw Error(`Star Cineplex returned HTTP ${response.status}.`);
  return response.json();
}

const name = item => typeof item.name === "string" ? item.name : item.name.en;

export async function catalog(slug) {
  const [movie, venues, halls] = await Promise.all([
    read(`catalog/api/movies/${encodeURIComponent(slug)}`),
    read("catalog/api/venues"), read("catalog/api/halls")
  ]);
  if (!validId(movie.id) || movie.slug !== slug) throw Error("Cannot identify this movie.");
  const branches = venues.filter(v => v.ownerOrgId === org && v.isActive && validId(v.id))
    .map(v => ({
      id: v.id, name: name(v),
      halls: halls.filter(h => h.venueId === v.id && h.isActive && validId(h.id))
        .map(h => ({ id: h.id, name: name(h), tier: h.tier }))
    })).filter(v => v.halls.length);
  if (!branches.length) throw Error("No theaters were returned.");
  return { movie: { id: movie.id, slug, title: movie.title.en || movie.title }, venues: branches };
}

function betterGroup(candidate, current, choices) {
  if (!current) return true;
  if (candidate.date !== current.date) return candidate.date < current.date;
  if (candidate.total !== current.total) return candidate.total < current.total;
  if (candidate.hallRank !== current.hallRank) return candidate.hallRank < current.hallRank;
  if (candidate.position !== current.position)
    return choices.indexOf(candidate.position) < choices.indexOf(current.position);
  return candidate.time < current.time;
}

export async function findMatch(plan, signal) {
  const listing = await read(`inventory/api/shows?movieId=${plan.movie.id}`, signal);
  if (!Array.isArray(listing)) throw Error("Unexpected showtime listing.");
  const choices = choicesFor(plan);
  const suggestions = ["nearby", "any"];
  let match = null;
  let alternative = null;
  let maps = 0;
  let opensAt;
  for (const { show, venue, hall, minTotal, hallRank } of candidates(listing, plan)) {
    // Sorted by day, lowest advertised total, hall priority, then time.
    if (match && (show.date !== match.date || minTotal > match.total)) break;
    if (match && minTotal === match.total) {
      if (hallRank > match.hallRank) break;
      if (hallRank === match.hallRank && match.position === choices[0] && show.time >= match.time) break;
    }
    const map = await read(`inventory/api/shows/${show.id}/availability`, signal);
    if (map === null) continue;
    if (map.showId === show.id && map.salesWindowOpen === false) {
      const time = Date.parse(map.salesOpenAtUtc);
      if (time > Date.now() && (!opensAt || time < opensAt)) opensAt = time;
      continue;
    }
    maps++;
    const details = {
      showId: show.id, date: show.date, time: show.time, format: show.format,
      venue: venue.name, hall: hall.name, hallRank
    };
    const block = selectSeats(show, map, plan);
    if (block) {
      const candidate = { ...details, ...block };
      if (betterGroup(candidate, match, choices)) match = candidate;
    }
    // Suggestions never start a booking unless the user changes their preferences.
    if (!match && !choices.includes("any")) {
      const other = selectSeats(show, map, { ...plan, positions: suggestions });
      if (other) {
        const candidate = { ...details, ...other };
        if (betterGroup(candidate, alternative, suggestions)) alternative = candidate;
      }
    }
  }
  return { match, alternative: match ? null : alternative, maps, opensAt };
}
