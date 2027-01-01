import type { PictureScan } from "../api/client";

export function scanSummary(scan: PictureScan) {
  const count = scan.imported + scan.failed + scan.deferred + scan.retained;
  const total = scan.total.toLocaleString();
  const detail = [
    scan.imported.toLocaleString() + " imported",
    scan.deferred ? scan.deferred.toLocaleString() + " deferred" : "",
    scan.failed ? scan.failed.toLocaleString() + " failed" : "",
    scan.retained ? scan.retained.toLocaleString() + " retained" : "",
  ].filter(Boolean).join(" · ");
  if (scan.phase === "checking") {
    return { title: "Checking transfers", label: total + " files · " + scan.check_seconds + "s left", detail };
  }
  if (scan.phase === "queued" || scan.phase === "discovering") {
    return { title: "Scanning Pictures", label: scan.phase === "queued" ? "Queued" : total + " files found", detail };
  }
  const percent = scan.total ? Math.min(100, Math.floor(100 * count / scan.total)) : 0;
  return { title: scan.running ? "Scanning Pictures" : "Scan complete",
    label: count.toLocaleString() + " / " + total + " files", percent, detail };
}
