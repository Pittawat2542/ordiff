import {
  useLayoutEffect,
  useRef,
  type FocusEvent,
  type KeyboardEvent,
} from "react";

type Side = "before" | "after";

// Moving focus between hundreds of buttons needn't re-render the diff.
// Each region owns one tab stop, including when a modal shows the full file.
export function useLineGutter(
  extend: (side: Side, from: number, to: number) => void,
) {
  const ref = useRef<HTMLDivElement>(null);
  const stop = useRef<HTMLButtonElement | null>(null);
  const pendingFocus = useRef(false);

  function activate(button: HTMLButtonElement) {
    if (stop.current) stop.current.tabIndex = -1;
    stop.current = button;
    button.tabIndex = 0;
  }

  useLayoutEffect(() => {
    if (
      !ref.current ||
      (!pendingFocus.current && ref.current.contains(stop.current))
    )
      return;
    const first = ref.current.querySelector<HTMLButtonElement>(
      "button[data-gutter-side]",
    );
    if (!first) return;
    activate(first);
    if (pendingFocus.current) {
      pendingFocus.current = false;
      first.focus();
    }
  });

  function onFocus(event: FocusEvent<HTMLDivElement>) {
    if (
      event.target instanceof HTMLButtonElement &&
      event.target.dataset.gutterSide
    )
      activate(event.target);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const button = event.target;
    if (
      !(button instanceof HTMLButtonElement) ||
      event.altKey ||
      event.metaKey ||
      event.ctrlKey
    )
      return;
    const side = button.dataset.gutterSide;
    if (side !== "before" && side !== "after") return;
    const vertical = event.key === "ArrowDown" || event.key === "ArrowUp";
    const horizontal = event.key === "ArrowRight" || event.key === "ArrowLeft";
    if (!vertical && !horizontal) return;
    event.preventDefault();
    const targetSide = vertical
      ? side
      : event.key === "ArrowLeft"
        ? "before"
        : "after";
    if (horizontal && targetSide === side) return;
    // Stop at the nearest matching button, skipping syntax token subtrees.
    const walker = document.createTreeWalker(
      event.currentTarget,
      NodeFilter.SHOW_ELEMENT,
      (node) =>
        node instanceof HTMLButtonElement && node.dataset.gutterSide === targetSide
          ? NodeFilter.FILTER_ACCEPT
          : node.nodeName === "CODE"
            ? NodeFilter.FILTER_REJECT
            : NodeFilter.FILTER_SKIP,
    );
    walker.currentNode = button;
    const forward = event.key === "ArrowDown" || event.key === "ArrowRight";
    const next = forward ? walker.nextNode() : walker.previousNode();
    if (!(next instanceof HTMLButtonElement)) return;
    next.focus();
    if (vertical && event.shiftKey) extend(side, Number(button.value), Number(next.value));
  }

  return {
    region: { ref, onFocus, onKeyDown },
    focusNextPage() {
      pendingFocus.current = true;
    },
  };
}
