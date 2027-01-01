import { useEffect, useRef, type RefObject } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { locationOf, type Photo } from "../lib/photos";
import { pictureMapStyle } from "../lib/pictureSettings";

import api from "../api/client";
import { clusterPhotos, type PictureSpot } from "../lib/pictureClusters";

function stackIcon(spot: PictureSpot, root: string) {
  const stack = document.createElement("span");
  const previews = spot.items.slice(0, 5);
  for (let i = previews.length - 1; i >= 0; i--) {
    const image = document.createElement("img");
    image.alt = "";
    image.decoding = "async";
    image.src = api.thumbnailUrl(
      root,
      previews[i].path,
      160,
      undefined,
      0,
      "jpeg",
    );
    image.style.transform =
      "translate(" + i * 2 + "px," + -i * 2 + "px) rotate(" + i * 3 + "deg)";
    image.onerror = () => {
      image.hidden = true;
    };
    stack.append(image);
  }
  if (spot.items.length > 1) {
    const count = document.createElement("b");
    count.textContent = String(spot.items.length);
    stack.append(count);
  }
  return L.divIcon({
    className: "picture-stack",
    html: stack,
    iconSize: [54, 54],
    iconAnchor: [27, 27],
  });
}

export type MapCamera = {
  filter: string;
  center: [number, number];
  zoom: number;
};

export default function PictureMap({
  photos,
  root,
  onSpot,
  camera,
  filter = "",
  small = false,
}: {
  photos: Photo[];
  root?: string;
  onSpot?: (spot: PictureSpot) => void;
  camera?: RefObject<MapCamera | null>;
  filter?: string;
  small?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const open = useRef(onSpot);
  useEffect(() => {
    open.current = onSpot;
  }, [onSpot]);
  useEffect(() => {
    if (!ref.current) return;
    const map = L.map(ref.current, {
      attributionControl: false,
      scrollWheelZoom: !!root,
      zoomControl: !small,
      minZoom: 1,
      maxZoom: 19,
      preferCanvas: true,
      zoomAnimation: false,
    });
    const coords: L.LatLngTuple[] = [];
    for (const photo of photos) {
      const point = locationOf(photo);
      if (!point) continue;
      coords.push(point);
    }
    let disposed = false;
    function frame(online: boolean) {
      if (camera?.current?.filter === filter) {
        map.setView(camera.current.center, camera.current.zoom);
      } else if (coords.length) {
        map.fitBounds(coords, {
          maxZoom: online ? (small ? 14 : 15) : small ? 4 : 6,
          padding: root ? [48, 48] : [20, 20],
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
    if (coords.length) {
      let zoom = -1;
      let spots: PictureSpot[] = [];
      const markers = new Map<string, L.Layer>();
      function draw() {
        if (zoom !== map.getZoom()) {
          zoom = map.getZoom();
          // A dense gallery can contain thousands of captures on a single
          // street. Keep the side map bounded too, using smaller dots.
          spots = clusterPhotos(photos, zoom, root ? 78 : 8);
          for (const marker of markers.values()) marker.remove();
          markers.clear();
        }
        const viewport = map.getBounds().pad(0.1);
        for (const spot of spots) {
          const existing = markers.get(spot.id);
          if (!viewport.contains(spot.point)) {
            existing?.remove();
            markers.delete(spot.id);
          } else if (!existing) {
            if (!root) {
              const dot = L.circleMarker(spot.point, {
                radius: small ? 6 : 5,
                color: "white",
                weight: 2,
                fillColor: "#236adc",
                fillOpacity: 1,
                interactive: false,
              }).addTo(map);
              markers.set(spot.id, dot);
              continue;
            }
            const n = spot.items.length;
            const label =
              "View " +
              n +
              (n === 1 ? " item" : " items") +
              " at this location";
            const marker = L.marker(spot.point, {
              icon: stackIcon(spot, root),
              title: label,
              riseOnHover: true,
            }).addTo(map);
            marker.getElement()?.setAttribute("aria-label", label);
            marker.on("click", () => open.current?.(spot));
            marker.on("keydown", (e) => {
              if (
                e.originalEvent.key === "Enter" ||
                e.originalEvent.key === " "
              ) {
                e.originalEvent.preventDefault();
                open.current?.(spot);
              }
            });
            markers.set(spot.id, marker);
          }
        }
      }
      draw();
      map.on("moveend", draw);
    }
    const observer = new ResizeObserver(() => map.invalidateSize());
    observer.observe(ref.current);
    return () => {
      if (camera && coords.length) {
        const { lat, lng } = map.getCenter();
        camera.current = { filter, center: [lat, lng], zoom: map.getZoom() };
      }
      disposed = true;
      observer.disconnect();
      map.remove();
    };
  }, [photos, root, small, camera, filter]);
  return (
    <div
      className={"picture-map" + (small ? " mini" : "")}
      ref={ref}
      aria-label="Photo locations"
    />
  );
}
