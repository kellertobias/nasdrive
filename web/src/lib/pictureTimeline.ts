import type { Photo } from "./photos";

export function captureTime(photo: Photo) {
  // Imports without EXIF still have a library day, including personal shares.
  return (
    photo.captured ||
    photo.path
      .replace(/^Pictures\//, "")
      .slice(0, 10)
      .replaceAll("/", "-")
  );
}

export function oldestFirst(a: Photo, b: Photo) {
  const x = captureTime(a),
    y = captureTime(b);
  if (x !== y) return x < y ? -1 : 1;
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

export type PhotoGroup = {
  label: string;
  short: string;
  compact: string;
  items: Photo[];
};

// Store one offset per group, even if a single month contains thousands of rows.
// The row pitch includes its trailing gutter. The final row has no gutter.
export function layoutTimeline(
  groups: PhotoGroup[],
  width: number,
  mobile: boolean,
) {
  const gap = mobile ? 2 : 4;
  const columns = mobile
    ? 3
    : Math.max(1, Math.floor((width + gap) / (158 + gap)));
  const pitch = (width + gap) / columns;
  let height = 0;
  const sections = groups.map((group, i) => {
    const top = height + (i ? 16 : 0);
    const grid = top + (group.label ? 32 : 0);
    const rows = Math.ceil(group.items.length / columns);
    height = grid + rows * pitch - gap;
    return { group, top, grid, rows };
  });
  return { columns, gap, pitch, height, sections };
}

export type TimelineLayout = ReturnType<typeof layoutTimeline>;

function sectionAt({ sections }: TimelineLayout, offset: number) {
  let lo = 0,
    hi = sections.length;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (sections[mid].top <= offset) lo = mid;
    else hi = mid;
  }
  return lo;
}

// The title follows the last heading to come into view. Never count overscan
// as visible, including when a scrollbar drag jumps over multiple years.
export function timelineWindow(
  layout: TimelineLayout,
  top: number,
  bottom: number,
) {
  const { sections, pitch, columns } = layout;
  const start = top - pitch,
    end = bottom + pitch;
  const first = sectionAt(layout, start);
  const last = sectionAt(layout, end);
  const ranges = [];
  for (let i = first; i <= last; i++) {
    const { grid, rows, group } = sections[i];
    const row = Math.max(0, Math.floor((start - grid) / pitch));
    const limit = Math.min(rows, Math.ceil((end - grid) / pitch));
    ranges.push({
      section: i,
      start: row * columns,
      end: Math.max(0, Math.min(group.items.length, limit * columns)),
      y: grid + row * pitch,
    });
  }
  return { active: sectionAt(layout, bottom - 24), ranges };
}

// Keep the first visible photo at the same height through reflow or reindexing.
export function timelineAnchor(layout: TimelineLayout, top: number) {
  const { group, grid, rows } = layout.sections[sectionAt(layout, top)];
  const row = Math.min(
    rows - 1,
    Math.max(0, Math.floor((top - grid) / layout.pitch)),
  );
  return {
    label: group.label,
    path: group.items[row * layout.columns].path,
    offset: top - (grid + row * layout.pitch),
  };
}

export function anchorTop(
  layout: TimelineLayout,
  anchor: ReturnType<typeof timelineAnchor>,
) {
  const section = layout.sections.find((s) => s.group.label === anchor.label);
  if (!section) return;
  const idx = section.group.items.findIndex((p) => p.path === anchor.path);
  if (idx === -1) return;
  return (
    section.grid +
    Math.floor(idx / layout.columns) * layout.pitch +
    anchor.offset
  );
}
