import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Photo } from "../lib/photos";
import {
  anchorTop,
  layoutTimeline,
  timelineAnchor,
  timelineWindow,
  type PhotoGroup,
  type TimelineLayout,
} from "../lib/pictureTimeline";

type Frame = ReturnType<typeof timelineWindow> & {
  layout: TimelineLayout;
  scrollable: boolean;
  previous?: number;
};

function Month({ group }: { group: PhotoGroup }) {
  return (
    <>
      <span className="month-long">{group.label}</span>
      <span className="month-short">{group.short}</span>
      <span className="month-compact">{group.compact}</span>
    </>
  );
}

function MonthFlap({ frame }: { frame: Frame }) {
  const { active, previous, layout } = frame;
  const month = layout.sections[active].group;
  const old =
    previous === undefined ? undefined : layout.sections[previous].group;
  return (
    <span
      className="picture-month"
      title={month.label}
      key={month.label}
      data-direction={
        previous === undefined ? undefined : previous < active ? "up" : "down"
      }
    >
      <span className="month-current">
        <Month group={month} />
      </span>
      {old && (
        <span className="month-motion" aria-hidden="true">
          <span className="month-still">
            <Month group={old} />
          </span>
          <span className="month-out">
            <Month group={old} />
          </span>
          <span className="month-in">
            <Month group={month} />
          </span>
        </span>
      )}
    </span>
  );
}

export function PictureTimeline({
  groups,
  latest,
  monthHost,
  children,
}: {
  groups: PhotoGroup[];
  latest: boolean;
  monthHost: HTMLElement | null;
  children: (photo: Photo) => ReactNode;
}) {
  const track = useRef<HTMLDivElement>(null);
  const bubble = useRef<HTMLOutputElement>(null);
  const [frame, setFrame] = useState<Frame>();
  const position = useRef<{
    end: boolean;
    anchor?: ReturnType<typeof timelineAnchor>;
  } | null>(null);

  useLayoutEffect(() => {
    const list = track.current!;
    const badge = bubble.current;
    const main = list.parentElement!;
    const header = main.querySelector<HTMLElement>(".picture-header")!;
    const mobile = window.matchMedia("(max-width: 760px)");
    let layout: TimelineLayout;
    let offset = 0,
      viewport = 0;
    let timer: number | undefined;
    let previousTop = 0;
    let viewportTop = 0;

    function update(scrolling: boolean) {
      const scrollTop = main.scrollTop;
      const limit = main.scrollHeight - main.clientHeight;
      const top = scrollTop - offset;
      const bottom = top + viewport;
      const view = timelineWindow(layout, top, bottom);
      const end = limit - scrollTop <= 2;
      position.current = {
        end,
        anchor: top > 0 ? timelineAnchor(layout, top) : undefined,
      };
      setFrame((old) => {
        if (
          old?.layout === layout &&
          old.active === view.active &&
          old.ranges.length === view.ranges.length &&
          old.ranges.every((range, i) => {
            const next = view.ranges[i];
            return (
              range.section === next.section &&
              range.start === next.start &&
              range.end === next.end
            );
          })
        )
          return old;
        const previous =
          scrolling && old?.layout === layout
            ? old.active === view.active
              ? old.previous
              : old.active
            : undefined;
        return { layout, scrollable: limit > 0, ...view, previous };
      });

      if (badge && scrolling && bottom > 0) {
        badge.hidden = false;
        badge.textContent = layout.sections[view.active].group.label;
        const progress = scrollTop / Math.max(1, limit);
        badge.style.top = viewportTop + 8 + progress * (viewport - 56) + "px";
        clearTimeout(timer);
        timer = window.setTimeout(() => {
          badge.hidden = true;
        }, 900);
      }
      previousTop = scrollTop;
    }

    function measure() {
      const width = list.getBoundingClientRect().width;
      if (!width) return;
      const last = position.current;
      layout = layoutTimeline(groups, width, mobile.matches);
      // The scrolling surface has its final size before the first tile mounts.
      list.style.height = layout.height + "px";
      offset = list.offsetTop - header.offsetHeight;
      viewport = main.clientHeight - header.offsetHeight;
      viewportTop = main.getBoundingClientRect().bottom - viewport;
      if (latest && (!last || last.end)) {
        main.scrollTop = main.scrollHeight;
      } else if (last?.anchor) {
        const top = anchorTop(layout, last.anchor);
        if (top !== undefined) main.scrollTop = top + offset;
      }
      update(false);
    }
    function scroll() {
      if (layout && previousTop !== main.scrollTop) update(true);
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(main);
    // Import progress, errors and the lazy map can all change the grid offset.
    for (const child of main.children)
      if (child !== list) observer.observe(child);
    mobile.addEventListener("change", measure);
    main.addEventListener("scroll", scroll, { passive: true });
    return () => {
      observer.disconnect();
      mobile.removeEventListener("change", measure);
      main.removeEventListener("scroll", scroll);
      clearTimeout(timer);
      if (badge) badge.hidden = true;
    };
  }, [groups, latest]);

  const layout = frame?.layout;
  return (
    <div className="picture-timeline" data-flat={!groups[0].label || undefined} ref={track}>
      {frame?.scrollable &&
        monthHost &&
        createPortal(<MonthFlap frame={frame} />, monthHost)}
      {layout &&
        frame.ranges.map(({ section, start, end, y }) => {
          const { group, top } = layout.sections[section];
          return (
            <section key={group.label} data-month={group.label || undefined} style={{ top }}>
              {group.label && <h2>{group.label}</h2>}
              {end > start && (
                <div
                  className="photos-grid"
                  style={{
                    top: y - top,
                    gridTemplateColumns:
                      "repeat(" + layout.columns + ", minmax(0, 1fr))",
                    gap: layout.gap,
                  }}
                >
                  {group.items.slice(start, end).map(children)}
                </div>
              )}
            </section>
          );
        })}
      {groups[0].label && (
        <output className="scroll-date" ref={bubble} aria-hidden="true" hidden />
      )}
    </div>
  );
}
