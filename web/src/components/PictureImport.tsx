import { useRef, useState } from "react";
import { getExternalDropFiles, hasExternalFileDrag } from "../lib/fileDrag";
import { useQueryClient } from "@tanstack/react-query";
import { useFileOperations } from "../lib/transferJobs";
import { PictureScanProgress } from "./PictureScanProgress";
import { apiFetch, type PictureScan, type FileOperations } from "../api/client";
import { Icon } from "./Icon";

export function PictureImport({
  root,
  album,
  busy,
  empty,
  upload,
  browse,
}: {
  root: string;
  album?: string;
  busy: boolean;
  empty: boolean;
  upload: (files: File[]) => void;
  browse: () => void;
}) {
  const panel = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const queryClient = useQueryClient();
  const operations = useFileOperations(true);
  const scan = operations.scan?.root === root ? operations.scan : null;
  const [scanError, setScanError] = useState("");
  const [starting, setStarting] = useState(false);
  async function startScan() {
    if (scan?.running || starting) return;
    setStarting(true);
    setScanError("");
    try {
      const current = await apiFetch<PictureScan>("/api/photos/" + encodeURIComponent(root) + "/scan", {
        method: "POST",
      });
      // Show the job immediately, including when the transfer poll is idle.
      queryClient.setQueryData<FileOperations>(["transfer-jobs"], (old) => ({
        jobs: old?.jobs ?? [], picture_scan: current,
      }));
      void queryClient.invalidateQueries({ queryKey: ["transfer-jobs"] });
    } catch {
      setScanError("Unable to start a scan.");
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
          setScanError("");
          void queryClient.invalidateQueries({ queryKey: ["transfer-jobs"] });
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
          accept="image/*,video/mp4,video/quicktime,video/x-m4v,.m4v,.arw,.dng,.cr2,.cr3,.nef,.nrw,.raf,.rw2,.orf,.pef,.srw"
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
          onClick={() => void startScan()}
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
          <PictureScanProgress scan={scan} />
        )}
      </dialog>
    </>
  );
}
