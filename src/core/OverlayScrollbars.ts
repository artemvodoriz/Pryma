interface ScrollbarEntry {
  vTrack?: HTMLElement;
  vThumb?: HTMLElement;
  hTrack?: HTMLElement;
  hThumb?: HTMLElement;
}

const MIN_THUMB_PX = 24;
const EDGE_INSET_PX = 2;

/**
 * Attaches floating overlay scrollbars across all scrollable containers in the app.
 * Native scrollbars are hidden via CSS so content fills 100% of its box with zero layout gutter.
 */
export function initOverlayScrollbars(): () => void {
  const layer = document.createElement("div");
  layer.className = "pryma-ov-sb-layer";
  document.body.appendChild(layer);

  const entries = new Map<HTMLElement, ScrollbarEntry>();
  let rafId = 0;

  const removeEntry = (el: HTMLElement) => {
    const entry = entries.get(el);
    if (!entry) return;
    entry.vTrack?.remove();
    entry.hTrack?.remove();
    entries.delete(el);
  };

  const attachThumbDrag = (
    track: HTMLElement,
    thumb: HTMLElement,
    el: HTMLElement,
    axis: "v" | "h"
  ) => {
    let dragging = false;
    let startPointer = 0;
    let startScroll = 0;

    thumb.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      dragging = true;
      startPointer = axis === "v" ? e.clientY : e.clientX;
      startScroll = axis === "v" ? el.scrollTop : el.scrollLeft;
      track.classList.add("is-dragging");
      thumb.setPointerCapture(e.pointerId);
    });

    thumb.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const delta = (axis === "v" ? e.clientY : e.clientX) - startPointer;
      if (axis === "v") {
        const trackLen = track.clientHeight;
        const thumbLen = thumb.offsetHeight;
        const maxThumbTravel = Math.max(1, trackLen - thumbLen);
        const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
        el.scrollTop = startScroll + (delta / maxThumbTravel) * maxScroll;
      } else {
        const trackLen = track.clientWidth;
        const thumbLen = thumb.offsetWidth;
        const maxThumbTravel = Math.max(1, trackLen - thumbLen);
        const maxScroll = Math.max(1, el.scrollWidth - el.clientWidth);
        el.scrollLeft = startScroll + (delta / maxThumbTravel) * maxScroll;
      }
    });

    const endDrag = (e: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      track.classList.remove("is-dragging");
      if (thumb.hasPointerCapture(e.pointerId)) {
        thumb.releasePointerCapture(e.pointerId);
      }
    };
    thumb.addEventListener("pointerup", endDrag);
    thumb.addEventListener("pointercancel", endDrag);

    track.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || e.target === thumb) return;
      e.preventDefault();
      e.stopPropagation();
      const rect = track.getBoundingClientRect();
      if (axis === "v") {
        const ratio = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
        el.scrollTop = ratio * (el.scrollHeight - el.clientHeight);
      } else {
        const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
        el.scrollLeft = ratio * (el.scrollWidth - el.clientWidth);
      }
    });
  };

  const updateElement = (el: HTMLElement) => {
    if (!el.isConnected || el.dataset.noOverlayScrollbar === "true") {
      removeEntry(el);
      return;
    }

    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      removeEntry(el);
      return;
    }

    const hasVOverflow = el.scrollHeight > el.clientHeight + 1;
    const hasHOverflow = el.scrollWidth > el.clientWidth + 1;
    if (!hasVOverflow && !hasHOverflow) {
      removeEntry(el);
      return;
    }

    const style = getComputedStyle(el);
    const showV =
      hasVOverflow && (style.overflowY === "auto" || style.overflowY === "scroll");
    const showH =
      hasHOverflow && (style.overflowX === "auto" || style.overflowX === "scroll");

    if (!showV && !showH) {
      removeEntry(el);
      return;
    }

    let entry = entries.get(el);
    if (!entry) {
      entry = {};
      entries.set(el, entry);
    }

    const zIndex = el.closest(".pryma-modal-overlay.is-blocking")
      ? "1450"
      : el.closest(".pryma-modal-overlay")
        ? "1100"
        : "900";

    if (showV) {
      if (!entry.vTrack || !entry.vThumb) {
        const vTrack = document.createElement("div");
        vTrack.className = "pryma-ov-sb is-v";
        const vThumb = document.createElement("div");
        vThumb.className = "pryma-ov-sb-thumb";
        vTrack.appendChild(vThumb);
        attachThumbDrag(vTrack, vThumb, el, "v");
        layer.appendChild(vTrack);
        entry.vTrack = vTrack;
        entry.vThumb = vThumb;
      }
      const trackTop = rect.top + EDGE_INSET_PX;
      const trackHeight = Math.max(
        MIN_THUMB_PX,
        rect.height - EDGE_INSET_PX * 2 - (showH ? 10 : 0)
      );
      entry.vTrack.style.top = `${trackTop}px`;
      entry.vTrack.style.left = `${rect.right - 10 - EDGE_INSET_PX}px`;
      entry.vTrack.style.height = `${trackHeight}px`;
      entry.vTrack.style.zIndex = zIndex;

      const ratio = el.clientHeight / el.scrollHeight;
      const thumbH = Math.max(MIN_THUMB_PX, Math.round(trackHeight * ratio));
      const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
      const thumbTop = Math.round(
        (el.scrollTop / maxScroll) * Math.max(0, trackHeight - thumbH)
      );
      entry.vThumb.style.height = `${thumbH}px`;
      entry.vThumb.style.top = `${thumbTop}px`;
    } else if (entry.vTrack) {
      entry.vTrack.remove();
      entry.vTrack = undefined;
      entry.vThumb = undefined;
    }

    if (showH) {
      if (!entry.hTrack || !entry.hThumb) {
        const hTrack = document.createElement("div");
        hTrack.className = "pryma-ov-sb is-h";
        const hThumb = document.createElement("div");
        hThumb.className = "pryma-ov-sb-thumb";
        hTrack.appendChild(hThumb);
        attachThumbDrag(hTrack, hThumb, el, "h");
        layer.appendChild(hTrack);
        entry.hTrack = hTrack;
        entry.hThumb = hThumb;
      }
      const isHTop = el.dataset.overlayScrollbarHPosition === "top";
      entry.hTrack.classList.toggle("is-top", isHTop);
      const trackLeft = rect.left + EDGE_INSET_PX;
      const trackWidth = Math.max(
        MIN_THUMB_PX,
        rect.width - EDGE_INSET_PX * 2 - (showV ? 10 : 0)
      );
      entry.hTrack.style.left = `${trackLeft}px`;
      entry.hTrack.style.top = isHTop
        ? `${rect.top}px`
        : `${rect.bottom - 10 - EDGE_INSET_PX}px`;
      entry.hTrack.style.width = `${trackWidth}px`;
      entry.hTrack.style.zIndex = zIndex;

      const ratio = el.clientWidth / el.scrollWidth;
      const thumbW = Math.max(MIN_THUMB_PX, Math.round(trackWidth * ratio));
      const maxScroll = Math.max(1, el.scrollWidth - el.clientWidth);
      const thumbLeft = Math.round(
        (el.scrollLeft / maxScroll) * Math.max(0, trackWidth - thumbW)
      );
      entry.hThumb.style.width = `${thumbW}px`;
      entry.hThumb.style.left = `${thumbLeft}px`;
    } else if (entry.hTrack) {
      entry.hTrack.remove();
      entry.hTrack = undefined;
      entry.hThumb = undefined;
    }
  };

  const syncAll = () => {
    rafId = 0;
    for (const el of Array.from(entries.keys())) {
      updateElement(el);
    }
    const all = document.body.getElementsByTagName("*");
    for (let i = 0; i < all.length; i++) {
      const node = all[i];
      if (!(node instanceof HTMLElement)) continue;
      if (node === layer || layer.contains(node)) continue;
      if (node.tagName === "INPUT" || node.tagName === "TEXTAREA" || node.tagName === "CANVAS") {
        continue;
      }
      if (node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1) {
        updateElement(node);
      }
    }
  };

  const scheduleSync = () => {
    if (rafId !== 0) return;
    rafId = window.requestAnimationFrame(syncAll);
  };

  const onScroll = (e: Event) => {
    if (e.target instanceof HTMLElement) {
      updateElement(e.target);
    }
    scheduleSync();
  };

  window.addEventListener("scroll", onScroll, true);
  window.addEventListener("resize", scheduleSync);

  const observer = new MutationObserver(scheduleSync);
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["style", "class"],
  });

  scheduleSync();

  return () => {
    if (rafId !== 0) window.cancelAnimationFrame(rafId);
    window.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("resize", scheduleSync);
    observer.disconnect();
    for (const el of Array.from(entries.keys())) {
      removeEntry(el);
    }
    layer.remove();
  };
}
