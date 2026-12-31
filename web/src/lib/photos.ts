export interface Photo {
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
    const text = [p.name, p.tags, p.captured, p.path.slice(0, 10)]
      .join(" ")
      .toLocaleLowerCase();
    if (!words.every((word) => text.includes(word))) continue;
    const date = p.path.slice(0, 10);
    if (!days.has(date)) days.set(date, []);
    days.get(date)!.push(p);
  }
  return days;
}
