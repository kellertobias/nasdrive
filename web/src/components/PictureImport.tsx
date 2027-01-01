import { useRef, useState } from "react";
import { getExternalDropFiles, hasExternalFileDrag } from "../lib/fileDrag";
import { Icon } from "./Icon";

export function PictureImport({
  album,
  busy,
  empty,
  upload,
  browse,
}: {
  album?: string;
  busy: boolean;
  empty: boolean;
  upload: (files: File[]) => void;
  browse: () => void;
}) {
  const panel = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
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
        onClick={() => panel.current?.showModal()}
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
      </dialog>
    </>
  );
}
