import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "../api/client";
import { useMemo } from "react";
import {
  groupLocations,
  type City,
  type Photo,
  type MediaKind,
  type ImageType,
} from "./photos";
export type Source = { root: string; path: string };
export const mapPreference = "picture-map-style";
export function pictureMapStyle() {
  return localStorage.getItem(mapPreference) === "local" ? "local" : "streets";
}
export type Settings = {
  root: string | null;
  mode: "off" | "legacy" | "shared" | "personal";
  admin: boolean;
  configured: string | null;
  sources: Source[];
  hiddenKinds?: MediaKind[];
  imageTypes?: ImageType[];
};
export function usePictureSettings(enabled = true) {
  return useQuery({
    queryKey: ["photo-settings"],
    queryFn: () => apiFetch<Settings>("/api/photos"),
    enabled,
    staleTime: 15000,
  });
}
export function saveSource(root: string, src: Source, remove: boolean) {
  return apiFetch<void>(
    "/api/photos/" + encodeURIComponent(root) + "/sources",
    { method: "POST", body: JSON.stringify({ ...src, remove }) },
  );
}
export const pictureImport = (root: string, path: string, folder: boolean) =>
  "/photos?" +
  new URLSearchParams({ from: root, path, kind: folder ? "folder" : "file" });
export const isMedia = (name: string) =>
  /\.(jpe?g|png|heic|heif|avif|gif|webp|bmp|tiff?|arw|dng|cr2|cr3|nef|nrw|raf|rw2|orf|pef|srw|mov|mp4|m4v)$/i.test(
    name,
  );
export function browserDevice() {
  const a = navigator.userAgent;
  const platform = /iPad/.test(a)
    ? "iPad"
    : /iPhone/.test(a)
      ? "iPhone"
      : /Android/.test(a)
        ? "Android"
        : /Macintosh/.test(a)
          ? "Mac"
          : /Windows/.test(a)
            ? "Windows"
            : /Linux/.test(a)
              ? "Linux"
              : "Web";
  const browser = /Edg\//.test(a)
    ? "Edge"
    : /Chrome\//.test(a)
      ? "Chrome"
      : /Firefox\//.test(a)
        ? "Firefox"
        : /Safari\//.test(a)
          ? "Safari"
          : "Browser";
  return platform + " · " + browser;
}

export function useCityGroups(photos: Photo[] | undefined, enabled: boolean) {
  const cities = useQuery({
    queryKey: ["picture-cities"],
    queryFn: async () => (await import("./cities.json")).default as City[],
    enabled,
    staleTime: Infinity,
  });
  const groups = useMemo(
    () =>
      enabled && photos && cities.data
        ? groupLocations(photos, cities.data)
        : [],
    [enabled, photos, cities.data],
  );
  return {
    groups,
    loading: enabled && cities.isPending,
    failed: enabled && cities.isError,
  };
}
