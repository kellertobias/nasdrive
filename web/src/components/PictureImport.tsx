import { useEffect, useEffectEvent, useRef, useState } from "react";
import { getExternalDropFiles, hasExternalFileDrag } from "../lib/fileDrag";
import { apiFetch } from "../api/client";
import { Icon } from "./Icon";

type Scan = {
  running: boolean;
  total: number;
  imported: number;
  deferred: number;
  failed: number;
  retained: number;
  error?: string;
};

function report(scan: Scan) {
  if (scan.error) return scan.error;
  const done = scan.imported + scan.deferred + scan.failed + scan.retained;
  if (scan.running && !done) return scan.total
    ? "Checking " + scan.total + " files for changes. This takes at least a minute."
    : "Scanning _import and its subfolders…";
  if (!scan.total) return "No photos or videos found in _import.";
  return [
    scan.running ? "Scanning " + done + " of " + scan.total : "Scan complete",
    scan.imported + " imported",
    scan.deferred ? scan.deferred + " still copying or unavailable" : "",
    scan.failed ? scan.failed + " failed" : "",
    scan.retained ? scan.retained + " kept in _import" : "",
  ].filter(Boolean).join(" · ");
}

export function PictureImport({
  scanUrl,
  onScanned,
  album,
  busy,
  empty,
  upload,
  browse,
}: {
  scanUrl: string;
  onScanned: () => void;
  album?: string;
  busy: boolean;
  empty: boolean;
  upload: (files: File[]) => void;
  browse: () => void;
}) {
  const panel = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const [scan, setScan] = useState<Scan>();
  const [scanError, setScanError] = useState("");
  const [starting, setStarting] = useState(false);
  const completed = useEffectEvent(onScanned);
  useEffect(() => {
    if (!scan?.running) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const current = await apiFetch<Scan>(scanUrl);
        if (!cancelled) {
          setScan(current);
          if (!current.running) completed();
        }
      } catch {
        if (!cancelled) {
          setScan(undefined);
          setScanError("Unable to check scan progress. Reopen Import to try again.");
        }
      }
    }, 3500);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [scan, scanUrl]);
  async function checkScan(start: boolean) {
    if (scan?.running || starting) return;
    setStarting(true);
    setScanError("");
    try {
      const current = await apiFetch<Scan>(scanUrl, { method: start ? "POST" : "GET" });
      if (start || current.running || current.total || current.error) setScan(current);
    } catch {
      setScanError(start ? "Unable to start a scan." : "Scan status unavailable.");
    } finally {
      setStarting(false);
    }
  }
  function importFiles(files: File[]) {
    if (!files.length || busy) return;
    panel.current?.close();
    upload(files);
  }
  return (
    <>
      <button
        className={empty ? "primary" : "picture-import-action"}
        disabled={busy}
        aria-haspopup="dialog"
        onClick={() => {
          panel.current?.showModal();
          void checkScan(false);
        }}
      >
        <Icon name="upload" size={16} /> Import
      </button>
      <dialog
        ref={panel}
        className="picture-import-dialog"
        aria-labelledby="picture-import-title"
        onClose={() => setDrag(false)}
        onDragOver={(event) => {
          event.stopPropagation();
          if (!hasExternalFileDrag(event.dataTransfer)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
          setDrag(true);
        }}
        onDragLeave={(event) => {
          event.stopPropagation();
          if (
            !(event.relatedTarget instanceof Node) ||
            !event.currentTarget.contains(event.relatedTarget)
          )
            setDrag(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setDrag(false);
          importFiles(getExternalDropFiles(event.dataTransfer));
        }}
      >
        <header>
          <h2 id="picture-import-title">Import photos and videos</h2>
          <button
            aria-label="Close import"
            onClick={() => panel.current?.close()}
          >
            <Icon name="x" />
          </button>
        </header>
        {album && (
          <p>
            Adding to <strong>{album}</strong>
          </p>
        )}
        <input
          ref={picker}
          type="file"
          hidden
          multiple
          accept="image/*,video/mp4,video/quicktime,.arw,.dng,.cr2,.cr3,.nef,.nrw,.raf,.rw2,.orf,.pef,.srw"
          onChange={(event) => {
            importFiles(Array.from(event.target.files || []));
            event.target.value = "";
          }}
        />
        <button
          className="picture-upload-area"
          data-drag={drag}
          onClick={() => picker.current?.click()}
        >
          <Icon name="upload" size={28} />
          <strong>Drop files here</strong>
          <span>or click to choose files</span>
        </button>
        <button
          className="picture-browse"
          onClick={() => {
            panel.current?.close();
            browse();
          }}
        >
          <Icon name="folder" />
          Import from share
          <Icon name="chevronRight" size={16} />
        </button>
        <button
          className="picture-browse picture-scan"
          disabled={busy || starting || scan?.running}
          onClick={() => void checkScan(true)}
        >
          <Icon name="folderSearch" />
          Scan file system
        </button>
        <p className="scan-help">
          Scan <strong>_import</strong> and its subfolders for the whole library.
          {album ? " Scanned items are not added to this album." : ""}
          {" "}Runs every 15 minutes. You can close this window.
        </p>
        {scanError ? <p role="alert">{scanError}</p> : scan && (
          <p role="status">{report(scan)}</p>
        )}
      </dialog>
    </>
  );
}
