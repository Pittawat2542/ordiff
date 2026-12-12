import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { ReviewController } from "../hooks/use-review";
import { useExitPresence } from "../hooks/use-exit-presence";
import { Icon } from "../icons";
import type { RefObject } from "react";
import { RepositorySwitcher } from "./repository-switcher";
import { Brand } from "./brand";
import { Button } from "./ui/button";
import type { DialogKind } from "./dialogs";
import { TextDiffLink } from "./text-diff-link";

export function Toolbar({
  review,
  repositoryTrigger,
  navigationTrigger,
  mobile,
  navigationVisible,
  feedbackOpen,
  wide,
  overflowOpen,
  setOverflowOpen,
  toggleNavigation,
  toggleFeedback,
  buildPrompt,
  openDialog,
}: {
  review: ReviewController;
  repositoryTrigger: RefObject<HTMLButtonElement | null>;
  navigationTrigger: RefObject<HTMLButtonElement | null>;
  mobile: boolean;
  navigationVisible: boolean;
  feedbackOpen: boolean;
  wide: boolean;
  overflowOpen: boolean;
  setOverflowOpen: (open: boolean) => void;
  toggleNavigation: () => void;
  toggleFeedback: () => void;
  buildPrompt: () => void;
  openDialog: (kind: DialogKind) => void;
}) {
  const { workspace, theme } = review;
  const navigation = mobile
    ? { label: "Open navigation", icon: "menu" }
    : navigationVisible
      ? { label: "Collapse sidebar", icon: "collapseSidebar" }
      : { label: "Expand sidebar", icon: "expandSidebar" };
  const headerRef = useRef<HTMLElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  const popoverId = useId();
  const { present: popoverPresent, exiting: popoverExiting } = useExitPresence(
    compact && overflowOpen,
    popoverRef,
  );

  useLayoutEffect(() => {
    const header = headerRef.current;
    if (!header) return;
    const measure = (width: number) => {
      if (width > 0) setCompact(width < 720);
    };
    measure(header.getBoundingClientRect().width);
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(([entry]) =>
        measure(
          entry.borderBoxSize?.[0]?.inlineSize ?? entry.contentRect.width,
        ),
      );
      observer.observe(header);
      return () => observer.disconnect();
    }
    const resize = () => measure(header.getBoundingClientRect().width);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);

  function dismiss() {
    setOverflowOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  }

  useLayoutEffect(() => {
    const popover = popoverRef.current;
    if (!popover) return;
    function position() {
      if (!popover || !triggerRef.current) return;
      const rect = triggerRef.current.getBoundingClientRect();
      popover.style.top = `${rect.bottom + 8}px`;
      popover.style.right = `${Math.max(12, window.innerWidth - rect.right)}px`;
      popover.style.maxHeight = `${Math.max(120, window.innerHeight - rect.bottom - 24)}px`;
    }
    if (overflowOpen) position();
    if (typeof popover.showPopover === "function") {
      if (overflowOpen && !popover.matches(":popover-open"))
        popover.showPopover();
      else if (!popoverPresent && popover.matches(":popover-open"))
        popover.hidePopover();
    }
    if (overflowOpen) {
      popover
        .querySelector<HTMLElement>("button:not(:disabled), a[href]")
        ?.focus();
      window.addEventListener("resize", position);
      return () => window.removeEventListener("resize", position);
    }
  }, [overflowOpen, popoverPresent]);

  useEffect(() => {
    if (!compact && overflowOpen) {
      setOverflowOpen(false);
      headerRef.current
        ?.querySelector<HTMLButtonElement>(".toolbar-utilities button")
        ?.focus();
    }
  }, [compact, overflowOpen, setOverflowOpen]);

  useEffect(() => {
    if (!overflowOpen) return;
    function pointer(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !popoverRef.current?.contains(event.target) &&
        !triggerRef.current?.contains(event.target)
      )
        setOverflowOpen(false);
    }
    function keyboard(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOverflowOpen(false);
        triggerRef.current?.focus();
      }
    }
    document.addEventListener("pointerdown", pointer);
    document.addEventListener("keydown", keyboard, true);
    return () => {
      document.removeEventListener("pointerdown", pointer);
      document.removeEventListener("keydown", keyboard, true);
    };
  }, [overflowOpen, setOverflowOpen]);

  const utilities = [
    ...(!workspace && review.mcpConfig
      ? [
          {
            label: "Connect agent",
            icon: "sparkle",
            action: () => openDialog("mcp"),
          },
        ]
      : []),
    ...(workspace
      ? [
          {
            label:
              workspace.planStatus === "current"
                ? "Review path ready"
                : "Connect agent",
            icon: "sparkle",
            action: () => openDialog("mcp"),
          },
          {
            label: "Refresh diff",
            icon: "retry",
            action: () => void review.refreshDiff(),
            disabled: review.busy,
            spinning: review.busy,
          },
        ]
      : []),
    {
      label: `Switch to ${theme === "light" ? "dark" : "light"} appearance`,
      icon: theme === "light" ? "moon" : "sun",
      action: review.toggleTheme,
    },
    {
      label: "Help and keyboard shortcuts",
      icon: "keyboard",
      action: () => openDialog("help"),
    },
  ];
  const actions = utilities.map((item) => (
    <Button
      key={
        item.icon === "moon" || item.icon === "sun" ? "appearance" : item.icon
      }
      variant={compact ? "unstyled" : "ghost"}
      className={`${compact ? "toolbar-menu-action" : ""} ${item.spinning ? "is-refreshing" : ""}`}
      aria-label={item.label}
      title={item.label}
      disabled={item.disabled}
      onClick={() => {
        if (compact) dismiss();
        item.action();
      }}
    >
      <Icon name={item.icon} />
      {(compact || (!workspace && item.icon === "sparkle")) && (
        <span>{item.label}</span>
      )}
    </Button>
  ));

  return (
    <header
      className={`toolbar ${compact ? "toolbar-compact" : ""}`}
      ref={headerRef}
    >
      <div className="toolbar-location">
        {workspace && (
          <Button
            ref={navigationTrigger}
            variant="ghost"
            size="icon"
            className={mobile ? undefined : "sidebar-toggle"}
            aria-label={navigation.label}
            title={mobile ? navigation.label : `${navigation.label} (⌘/Ctrl+B)`}
            aria-controls={mobile ? "navigation-dialog" : "review-sidebar"}
            aria-expanded={navigationVisible}
            aria-keyshortcuts={mobile ? undefined : "Meta+B Control+B"}
            onClick={toggleNavigation}
          >
            <Icon name={navigation.icon} />
          </Button>
        )}
        <Brand
          wordmark={!workspace}
          className={workspace ? "toolbar-brand mobile-only" : "toolbar-brand"}
        />
        {workspace && (
          <RepositorySwitcher
            review={review}
            triggerRef={repositoryTrigger}
            onManage={() => openDialog("repository")}
          />
        )}
        {workspace && (
          <span className="toolbar-context">
            <Icon name={review.mode === "demo" ? "book" : "branch"} />
            <span>
              {review.mode === "demo" ? "Sample review" : workspace.repo.branch}
            </span>
          </span>
        )}
      </div>
      <div className="toolbar-actions">
        {workspace && (
          <div className="toolbar-primary-actions">
            <Button
              variant="secondary"
              className="feedback-toggle"
              aria-label={`Feedback ${review.feedback.count} ${review.feedback.count === 1 ? "comment" : "comments"}`}
              aria-expanded={feedbackOpen}
              aria-controls={wide ? "feedback-rail" : "feedback-dialog"}
              onClick={toggleFeedback}
            >
              <Icon name="comment" />
              <span>Feedback</span>{" "}
              <span className="feedback-count">{review.feedback.count}</span>
            </Button>
            {!(wide && feedbackOpen) && (
              <Button
                variant="secondary"
                className="build-prompt-button"
                onClick={buildPrompt}
              >
                Build prompt
                <Icon name="arrow" />
              </Button>
            )}
          </div>
        )}
        {compact ? (
          <div
            className="toolbar-overflow"
            onBlur={(event) => {
              if (
                event.relatedTarget instanceof Node &&
                !event.currentTarget.contains(event.relatedTarget)
              )
                setOverflowOpen(false);
            }}
          >
            <Button
              ref={triggerRef}
              variant="ghost"
              aria-label="More actions"
              title="More actions"
              aria-expanded={overflowOpen}
              aria-controls={popoverId}
              onClick={() => (overflowOpen ? dismiss() : setOverflowOpen(true))}
            >
              <Icon name="more" />
            </Button>
            <div
              ref={popoverRef}
              id={popoverId}
              popover="manual"
              hidden={!popoverPresent}
              aria-hidden={!overflowOpen}
              inert={!overflowOpen}
              data-exiting={popoverExiting ? "" : undefined}
              className="toolbar-popover"
              role="group"
              aria-label="More actions"
            >
              <p className="toolbar-menu-heading">Workspace actions</p>
              {actions}
              <TextDiffLink compact />
            </div>
          </div>
        ) : (
          <div className="toolbar-utilities">
            {actions}
            <TextDiffLink />
          </div>
        )}
      </div>
    </header>
  );
}
