import { locationOf, type Photo } from "./photos.ts";

export type PictureSpot = {
  id: string;
  point: [number, number];
  items: Photo[];
};

// Bucket projected points, then compare adjacent cells so even locations
// straddling a boundary get a single, tappable stack. Anchors are fixed in
// world pixels at a given zoom, independent of panning and viewport size.
export function clusterPhotos(photos: Photo[], zoom: number, radius = 78) {
  const scale = 256 * 2 ** zoom;
  const spots: PictureSpot[] = [];
  const cells = new Map<
    string,
    { x: number; y: number; spot: PictureSpot }[]
  >();
  for (const photo of photos) {
    const point = locationOf(photo);
    if (!point) continue;
    const [lat, lon] = point;
    const phi =
      (Math.min(85.051129, Math.max(-85.051129, lat)) * Math.PI) / 180;
    const x = (scale * (lon + 180)) / 360;
    const y = (scale * (1 - Math.asinh(Math.tan(phi)) / Math.PI)) / 2;
    const col = Math.floor(x / radius);
    const row = Math.floor(y / radius);
    let nearby: PictureSpot | undefined;
    let distance = radius ** 2;
    for (let i = col - 1; i <= col + 1; i++) {
      for (let j = row - 1; j <= row + 1; j++) {
        for (const center of cells.get(i + "," + j) ?? []) {
          const d = (center.x - x) ** 2 + (center.y - y) ** 2;
          if (d < distance) {
            distance = d;
            nearby = center.spot;
          }
        }
      }
    }
    if (nearby) {
      nearby.items.push(photo);
    } else {
      // Library filenames use a content hash. Avoid coordinates in shared URLs.
      const id =
        "spot:" + zoom + ":" + photo.path.split("/").pop()!.slice(0, 32);
      const spot = { id, point, items: [photo] };
      spots.push(spot);
      const key = col + "," + row;
      const bucket = cells.get(key) ?? [];
      bucket.push({ x, y, spot });
      cells.set(key, bucket);
    }
  }
  return spots;
}
