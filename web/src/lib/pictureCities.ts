import { captureTime } from "./pictureTimeline.ts";
import type { CityGroup, Photo } from "./photos";

// Count completed month anniversaries in UTC. A January 31 capture reaches
// one month on the last day of February, not when February starts.
export function rankCities(
  groups: CityGroup[],
  visible: Photo[],
  now = new Date(),
) {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth() + 1;
  const day = now.getUTCDate();
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const dates = new Map(visible.map((p) => [p.path, captureTime(p)]));
  const ranked = [];
  for (const group of groups) {
    if (group.id === "other") continue;
    let score = 0,
      count = 0,
      latest = "",
      cover = "";
    for (const path of group.paths) {
      const taken = dates.get(path);
      if (!taken) continue;
      const [y, m, d] = taken.slice(0, 10).split("-").map(Number);
      const months =
        (year - y) * 12 + month - m - Number(day < Math.min(d, lastDay));
      score += 0.95 ** Math.max(0, months);
      count++;
      if (taken > latest) {
        latest = taken;
        cover = path;
      }
    }
    if (count)
      ranked.push({ id: group.id, label: group.label, count, score, cover });
  }
  return ranked
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.count - a.count ||
        a.label.localeCompare(b.label),
    )
    .slice(0, 10);
}
