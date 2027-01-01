export interface Face {
  id: string;
  name: string;
  bounds: number[];
}
export const mediaKinds = {
  camera: "Camera photos",
  screenshot: "Screenshots",
  generated: "Generated & exported",
  raw: "RAW",
  video: "Videos",
  other: "Other",
};
export type MediaKind = keyof typeof mediaKinds;
export interface Photo {
  kind?: MediaKind;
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
export const movie = (path: string) => /\.(mov|mp4)$/i.test(path);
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
      p.captured,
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

export function locationOf(p: Photo): [number, number] | null {
  const { GPSLatitude: lat, GPSLongitude: lon } = p.exif || {};
  return typeof lat === "number" &&
    typeof lon === "number" &&
    Math.abs(lat) <= 90 &&
    Math.abs(lon) <= 180
    ? [lat, lon]
    : null;
}
export function peopleIn(photos: Photo[]) {
  const result = new Map<string, { face: Face; photo: Photo; count: number }>();
  for (const photo of photos) {
    const counted = new Set<string>();
    for (const face of photo.faces ?? []) {
      if (counted.has(face.id)) continue;
      counted.add(face.id);
      const group = result.get(face.id);
      if (group) group.count++;
      else result.set(face.id, { face, photo, count: 1 });
    }
  }
  return [...result.values()]
    .sort((a, b) => b.count - a.count)
    .map((g, i) => ({ ...g, label: g.face.name || "Person " + (i + 1) }));
}
export function duplicateGroups(photos: Photo[]) {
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
  return [...groups.values()].filter((g) => g.length > 1);
}
export function monthTitle(date: string) {
  return new Date(
    date.slice(0, 7).replace("/", "-") + "-01T12:00:00",
  ).toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

export const sections = [
  ["albums", "Albums", "albums"],
  ["map", "Map", "map"],
  ["favorites", "Favorites", "heart"],
  ["duplicates", "Duplicates", "copy"],
  ["deleted", "Recently deleted", "trash"],
  ["people", "People", "people"],
] as const;
export type Section = "pictures" | (typeof sections)[number][0];
