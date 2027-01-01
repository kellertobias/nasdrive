import type { PictureScan } from "../api/client";

export function scanSummary(scan: PictureScan) {
  const count = scan.imported + scan.failed + scan.deferred + scan.retained;
  const total = scan.total.toLocaleString();
  const detail = [
    scan.imported.toLocaleString() + " imported",
    scan.deferred ? scan.deferred.toLocaleString() + " deferred" : "",
    scan.failed ? scan.failed.toLocaleString() + " failed" : "",
    scan.retained ? scan.retained.toLocaleString() + " retained" : "",
  ]
    .filter(Boolean)
    .join(" · ");
  if (scan.phase === "checking") {
    return {
      title: "Checking transfers",
      label: total + " files · " + scan.check_seconds + "s left",
      detail,
    };
  }
  if (scan.phase === "queued" || scan.phase === "discovering") {
    return {
      title: "Scanning Pictures",
      label: scan.phase === "queued" ? "Queued" : total + " files found",
      detail,
    };
  }
  const percent = scan.total
    ? Math.min(100, Math.floor((100 * count) / scan.total))
    : 0;
  const seconds = scan.remaining_seconds;
  const minutes = Math.ceil((seconds ?? 0) / 60);
  const eta =
    seconds == null
      ? "Estimating…"
      : seconds < 60
        ? "<1 min left"
        : "~" +
          (minutes >= 60
            ? Math.floor(minutes / 60) + "h " + (minutes % 60)
            : minutes) +
          " min left";
  return {
    title: scan.running ? "Scanning Pictures" : "Scan complete",
    label:
      (scan.running ? eta + " · " : "") +
      count.toLocaleString() +
      " / " +
      total +
      " files",
    percent,
    detail,
  };
}
