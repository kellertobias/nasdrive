export interface Face {
  id: string;
  name: string;
  bounds: number[];
  key?: boolean;
  faceId?: string;
}
export const mediaKinds: Record<string, string> = {
  camera: "Camera photos",
  screenshot: "Screenshots",
  generated: "Generated & exported",
  raw: "RAW",
  drawing: "Technical drawing",
  video: "Videos",
  other: "Other",
};
export type MediaKind = string;
export const typeIcons = [
  "image",
  "screen",
  "star",
  "file",
  "drawing",
  "fileType",
  "fileText",
  "fileCode",
  "filePresentation",
  "calendar",
] as const;
export type ImageType = {
  id: string;
  label: string;
  icon: (typeof typeIcons)[number];
  enabled: boolean;
};
export const defaultTypes: ImageType[] = Object.keys(mediaKinds)
  .filter((id) => id !== "video")
  .map((id, index) => ({
    id,
    label: mediaKinds[id],
    icon: typeIcons[index],
    enabled: true,
  }));
export interface Photo {
  kind?: MediaKind;
  kindOverride?: string;
  labels?: string;
  device: string;
  exif: Record<string, string | number>;
  checksum: string;
  visual: string | null;
  faces: Face[];
  deletedAt: number;
  indexed: boolean;
  scanned: boolean;
  path: string;
  name: string;
  tags: string;
  captured: string;
  favorite: boolean;
  hidden?: boolean;
}
export type ExifMatch = { key: string; value: string; make?: string };
export function exifMatch(photo: Photo, key: string): ExifMatch {
  const value = String(photo.exif[key]).trim();
  const make =
    key === "Model" && photo.exif.Make != null
      ? String(photo.exif.Make).trim()
      : undefined;
  return { key, value, make };
}

export function matchesExif(photo: Photo, match: ExifMatch) {
  const normalize = (value: string | number | undefined) =>
    String(value ?? "")
      .trim()
      .toLowerCase();
  return (
    photo.exif?.[match.key] != null &&
    normalize(photo.exif[match.key]) === normalize(match.value) &&
    (!match.make || normalize(photo.exif.Make) === normalize(match.make))
  );
}

export interface Album {
  name: string;
  paths: string[];
  cover: string | null;
}
export interface Library {
  photos: Photo[];
  deleted: Photo[];
  faceDetection: boolean;
  albums: Album[];
}
export const movie = (path: string) => /\.(mov|mp4|m4v)$/i.test(path);
export const title = (p: Photo) => p.name || p.path.split("/").pop() || p.path;
export function dayGroups(
  photos: Photo[],
  album: Album | undefined,
  favorites: boolean,
  search: string,
) {
  const paths = album && new Set(album.paths);
  const words = search.toLocaleLowerCase().trim().split(/\s+/);
  const days = new Map<string, Photo[]>();
  for (const p of photos) {
    if ((paths && !paths.has(p.path)) || (favorites && !p.favorite)) continue;
    const text = [
      p.name,
      p.tags,
      p.labels,
      p.faces?.map((f) => f.name).join(" "),
      p.faces?.length ? "person people" : "",
      p.kind,
      p.captured,
      p.captured?.slice(0, 10).replaceAll("-", "/") ||
        p.path.replace(/^Pictures\//, "").slice(0, 10),
    ]
      .join(" ")
      .toLocaleLowerCase();
    if (!words.every((word) => text.includes(word))) continue;
    const date = p.path.replace(/^Pictures\//, "").slice(0, 10);
    if (!days.has(date)) days.set(date, []);
    days.get(date)!.push(p);
  }
  return days;
}

function coordinate(value: string | number | undefined) {
  if (typeof value === "number") return value;
  return typeof value === "string" && value.trim() ? Number(value) : NaN;
}

export function locationOf(p: Photo): [number, number] | null {
  const lat = coordinate(p.exif?.GPSLatitude);
  const lon = coordinate(p.exif?.GPSLongitude);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? [lat, lon] : null;
}
export function peopleIn(photos: Photo[]) {
  const result = new Map<string, { face: Face; photo: Photo; count: number }>();
  for (const photo of photos) {
    const counted = new Set<string>();
    for (const face of photo.faces ?? []) {
      if (counted.has(face.id)) continue;
      counted.add(face.id);
      const group = result.get(face.id);
      if (group) {
        group.count++;
        if (
          face.key ||
          (!group.face.key &&
            face.bounds &&
            group.face.bounds &&
            face.bounds[2] * face.bounds[3] >
              group.face.bounds[2] * group.face.bounds[3])
        ) {
          group.face = face;
          group.photo = photo;
        }
      } else result.set(face.id, { face, photo, count: 1 });
    }
  }
  return [...result.values()]
    .sort((a, b) => b.count - a.count)
    .map((g, i) => ({ ...g, label: g.face.name || "Person " + (i + 1) }));
}
// Four 16-bit bands. A pair differing by at most six bits must share
// at least one band with at most one differing bit.
function fingerprint(visual: string | null) {
  return visual && /^[a-f0-9]{16}$/i.test(visual)
    ? [parseInt(visual.slice(0, 8), 16), parseInt(visual.slice(8), 16)]
    : null;
}

function bitCount(bits: number) {
  let count = 0;
  while (bits) {
    bits &= bits - 1;
    count++;
  }
  return count;
}

export function visualDistance(a: Photo, b: Photo) {
  const x = fingerprint(a.visual),
    y = fingerprint(b.visual);
  if (!x || !y) return a.visual && a.visual === b.visual ? 0 : 64;
  return bitCount(x[0] ^ y[0]) + bitCount(x[1] ^ y[1]);
}

const groupCache = new WeakMap<Photo[], Photo[][]>();

export function duplicateGroups(photos: Photo[]) {
  const cached = groupCache.get(photos);
  if (cached) return cached;
  const groups = new Map<string, Photo[]>();
  const signatures = new Map(
    photos
      .filter((p) => p.checksum && p.visual)
      .map((p) => [p.checksum, p.visual]),
  );
  for (const p of photos) {
    const key = signatures.get(p.checksum) || p.visual || p.checksum;
    if (!key) continue;
    const items = groups.get(key) ?? [];
    items.push(p);
    groups.set(key, items);
  }
  const bands = new Map<number, Photo[][]>();
  const result: Photo[][] = [];
  for (const items of groups.values()) {
    const bits = fingerprint(
      items[0].visual || signatures.get(items[0].checksum) || null,
    );
    if (!bits) {
      if (items.length > 1) result.push(items);
      continue;
    }
    const keys = [
      bits[0] >>> 16,
      bits[0] & 65535,
      bits[1] >>> 16,
      bits[1] & 65535,
    ].map((value, i) => value + i * 65536);
    let closest: Photo[] | undefined;
    let distance = 7;
    for (const band of keys) {
      for (let bit = -1; bit < 16; bit++) {
        const bucket = bands.get(bit < 0 ? band : band ^ (1 << bit));
        if (!bucket) continue;
        for (const candidate of bucket) {
          const diff = visualDistance(items[0], candidate[0]);
          if (diff < distance) {
            closest = candidate;
            distance = diff;
          }
        }
      }
    }
    if (closest) closest.push(...items);
    else {
      result.push(items);
      for (const band of keys) {
        const bucket = bands.get(band) ?? [];
        bucket.push(items);
        bands.set(band, bucket);
      }
    }
  }
  const matches = result.filter((g) => g.length > 1);
  groupCache.set(photos, matches);
  return matches;
}

export function availableSections(photos: Photo[] = []) {
  const favorites = photos.some((p) => p.favorite);
  const hidden = photos.some((p) => p.hidden);
  const duplicates = duplicateGroups(photos).length > 0;
  return sections.filter(([key]) =>
    key === "favorites"
      ? favorites
      : key === "hidden"
        ? hidden
        : key === "duplicates"
          ? duplicates
          : true,
  );
}
export function monthTitle(date: string, month: "long" | "short" = "long") {
  return new Date(
    date
      .replace(/^Pictures\//, "")
      .slice(0, 7)
      .replace("/", "-") + "-01T12:00:00",
  ).toLocaleDateString(undefined, { month, year: "numeric" });
}

export const sections = [
  ["albums", "Albums", "albums"],
  ["map", "Map", "map"],
  ["favorites", "Favorites", "heart"],
  ["hidden", "Hidden pictures", "hidden"],
  ["duplicates", "Duplicates", "copy"],
  ["deleted", "Recently deleted", "trash"],
  ["people", "People", "people"],
] as const;
export type Section = "pictures" | (typeof sections)[number][0];

export function pictureUrl(section: Section, id = "") {
  if (section === "map" && id.startsWith("spot:"))
    return "/photos?" + new URLSearchParams({ spot: id.slice(5) }) + "#map";
  const key =
    section === "albums" ? "album" : section === "people" ? "person" : "city";
  return (
    "/photos" +
    (id ? "?" + new URLSearchParams({ [key]: id }) : "") +
    (section === "pictures" ? "" : "#" + section)
  );
}

export type City = [string, number, number];
export type CityGroup = { id: string; label: string; paths: Set<string> };

// Geotags stay local. The map's place list is sparse, so leave remote
// locations unassigned rather than labeling them with a distant city.
export function groupLocations(photos: Photo[], cities: City[]) {
  const groups = new Map<string, CityGroup>();
  const bands = new Map<number, City[]>();
  for (const city of cities) {
    const band = Math.floor(city[1]);
    if (!bands.has(band)) bands.set(band, []);
    bands.get(band)!.push(city);
  }
  const radians = Math.PI / 180;
  const radius = Math.sin(50 / (2 * 6371)) ** 2;
  for (const photo of photos) {
    const point = locationOf(photo);
    if (!point) continue;
    const [lat, lon] = point;
    const cosLat = Math.cos(lat * radians);
    let best = radius;
    let nearest: City | undefined;
    for (let b = Math.floor(lat - 0.5); b <= Math.floor(lat + 0.5); b++) {
      for (const city of bands.get(b) ?? []) {
        const [, y, x] = city;
        if (Math.abs(lat - y) > 0.5) continue;
        const distance =
          Math.sin(((lat - y) * radians) / 2) ** 2 +
          cosLat *
            Math.cos(y * radians) *
            Math.sin(((lon - x) * radians) / 2) ** 2;
        if (distance < best) {
          best = distance;
          nearest = city;
        }
      }
    }
    const id = nearest ? nearest[1] + "," + nearest[2] : "other";
    const label = nearest?.[0] ?? "Other locations";
    if (!groups.has(id)) groups.set(id, { id, label, paths: new Set() });
    groups.get(id)!.paths.add(photo.path);
  }
  return [...groups.values()].sort((a, b) => a.label.localeCompare(b.label));
}
