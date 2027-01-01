import { useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { locationOf, title, type Photo } from "../lib/photos";
import { pictureMapStyle } from "../lib/pictureSettings";

export default function PictureMap({
  photos,
  open,
  small = false,
}: {
  photos: Photo[];
  open?: (photo: Photo) => void;
  small?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ref.current) return;
    const map = L.map(ref.current, {
      attributionControl: false,
      scrollWheelZoom: false,
      zoomControl: !small,
      minZoom: 1,
      maxZoom: 19,
      preferCanvas: true,
      zoomAnimation: false,
    });
    const coords: L.LatLngTuple[] = [];
    const locations = new Map<string, Photo[]>();
    for (const p of photos) {
      const ll = locationOf(p);
      if (!ll) continue;
      const key = ll.join(",");
      const list = locations.get(key) ?? [];
      list.push(p);
      locations.set(key, list);
    }
    for (const list of locations.values()) {
      const ll = locationOf(list[0])!;
      coords.push(ll);
      const dot = L.circleMarker(ll, {
        radius: small ? 6 : 9,
        color: "white",
        weight: 3,
        fillColor: "#236adc",
        fillOpacity: 1,
      }).addTo(map);
      const label = document.createElement("span");
      label.textContent =
        list.length === 1 ? title(list[0]) : list.length + " items";
      dot.bindTooltip(label);
      if (open) dot.on("click", () => open(list[0]));
    }
    let disposed = false;
    function frame(online: boolean) {
      if (coords.length) {
        map.fitBounds(coords, {
          maxZoom: online ? (small ? 14 : 15) : small ? 4 : 6,
          padding: [20, 20],
        });
      } else {
        const zoom = Math.round(Math.log2(map.getSize().x / 256));
        map.setView([20, 0], Math.max(1, zoom));
      }
    }

    const attribution = L.control.attribution({ prefix: false }).addTo(map);
    function localMap(unavailable: boolean) {
      map.setMaxZoom(14);
      frame(false);
      if (unavailable) attribution.addAttribution("Offline map");
      void import("./pictureMapLocal").then(({ addLocalMap }) => {
        if (!disposed) addLocalMap(map, coords);
      });
    }
    if (pictureMapStyle() === "local") {
      localMap(false);
    } else {
      // Only request tiles for the framed viewport. Never prefetch or
      // cache street tiles in the service worker.
      frame(true);
      const tiles = L.tileLayer(
        "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
        {
          maxZoom: 19,
          noWrap: true,
          updateWhenIdle: true,
          referrerPolicy: "strict-origin-when-cross-origin",
          attribution:
            '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
        },
      );
      tiles.once("tileerror", () => {
        if (disposed) return;
        tiles.remove();
        localMap(true);
      });
      tiles.addTo(map);
    }
    const observer = new ResizeObserver(() => map.invalidateSize());
    observer.observe(ref.current);
    return () => {
      disposed = true;
      observer.disconnect();
      map.remove();
    };
  }, [photos, open, small]);
  return (
    <div
      className={"picture-map" + (small ? " mini" : "")}
      ref={ref}
      aria-label="Photo locations"
    />
  );
}
