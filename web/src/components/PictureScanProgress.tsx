import type { PictureScan } from "../api/client";

import { scanSummary } from "../lib/pictureScan";

export function PictureScanProgress({ scan }: { scan: PictureScan }) {
  const { title, label, percent, detail } = scanSummary(scan);
  if (scan.error) return <p role="alert">{scan.error}</p>;
  if (!scan.running && !scan.total)
    return <p role="status">No photos or videos found in _import.</p>;
  return (
    <div className="picture-scan-progress" role="status">
      <div>
        <strong>{title}</strong>
        <span className="tabular-nums">{percent === undefined ? label : percent + "%"}</span>
      </div>
      <div className="picture-scan-track" role="progressbar" aria-label="Pictures scan"
        aria-valuetext={label} aria-valuenow={percent}>
        <div className={percent === undefined ? "operation-progress-indeterminate" : undefined}
          style={{ width: percent === undefined ? "33%" : percent + "%" }} />
      </div>
      <span>{percent === undefined ? "_import and subfolders" : label + " · " + detail}</span>
    </div>
  );
}
