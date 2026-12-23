import { CycleToolbar } from "./components/cycle-toolbar";
import "./cycle.css";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useReview } from "./hooks/use-review";
import { Onboarding } from "./components/onboarding";
import { Sidebar } from "./components/sidebar";
import { ReviewContent, ReviewFooter } from "./components/review-content";
import {
  AppDialog,
  NativeDialog,
  type DialogKind,
} from "./components/dialogs";
import { Button } from "./components/ui/button";
import { FeedbackPanel } from "./components/feedback-panel";
import { PromptBuilder } from "./components/prompt-builder";
import { Toolbar } from "./components/toolbar";
import { FeedbackRail } from "./components/feedback-rail";
import type { ReviewAction, FeedbackAnchor } from "./types";

const sidebarPreference = "ordiff.sidebarCollapsed";

export function App() {
  const review = useReview();
  const [dialog, setDialog] = useState<DialogKind | null>(null);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try {
      return localStorage.getItem(sidebarPreference) === "true";
    } catch {
      return false;
    }
  });
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [promptOpen, setPromptOpen] = useState(false);
  const [feedbackTab, setFeedbackTab] = useState<"file" | "general">("file");
  const [commentFocusId, setCommentFocusId] = useState<string | null>(null);
  const [wide, setWide] = useState(
    () => matchMedia("(min-width: 1280px)").matches,
  );
  const [mobile, setMobile] = useState(
    () => matchMedia("(max-width: 1023px)").matches,
  );
  const [focusSearch, setFocusSearch] = useState(false);
  const [revealAnchor, setRevealAnchor] = useState<FeedbackAnchor | null>(null);
  const clearReveal = useCallback(() => setRevealAnchor(null), []);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [expanded, setExpanded] = useState(new Set<string>());
  const toggleContext = useCallback((id: string) => {
    setExpanded((previous) => {
      const next = new Set(previous);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }, []);
  const repositoryTrigger = useRef<HTMLButtonElement>(null);
  const navigationTrigger = useRef<HTMLButtonElement>(null);
  const deferTrigger = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const focusAfterUndo = useRef(false);
  const { workspace, state, model } = review;
  const navigationVisible = mobile ? navOpen : !sidebarCollapsed;
  function updateSidebarCollapsed(collapsed: boolean) {
    if (collapsed && document.activeElement?.closest("#review-sidebar"))
      navigationTrigger.current?.focus({ preventScroll: true });
    setSidebarCollapsed(collapsed);
    try {
      localStorage.setItem(sidebarPreference, String(collapsed));
    } catch {
      // Keep the layout usable when preferences cannot be saved.
    }
  }
  useEffect(() => {
    const media = matchMedia("(min-width: 1280px)");
    const sync = () => setWide(media.matches);
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);
  useLayoutEffect(() => {
    setFeedbackOpen(false);
    setPromptOpen(false);
    setCommentFocusId(null);
    setFeedbackTab("file");
  }, [workspace?.repo.path]);
  useEffect(() => {
    const reveal = (event: Event) => {
      const anchor = (event as CustomEvent<FeedbackAnchor>).detail;
      if (!anchor) return;
      const target =
        model.sections.find((s) => s.id === anchor.sectionId) ||
        model.sections.find(
          (s) =>
            workspace?.cycle?.changes.matches[s.id]?.previousId ===
            anchor.sectionId,
        ) ||
        model.sections.find((s) => s.path === anchor.path);
      if (!target) return;
      review.clearFilters();
      review.dispatch({ type: "section", id: target.id });
      setRevealAnchor({ ...anchor });
      setFeedbackOpen(false);
    };
    window.addEventListener("ordiff:reveal-anchor", reveal);
    return () => window.removeEventListener("ordiff:reveal-anchor", reveal);
  }, [workspace, model]);
  function buildPrompt() {
    setOverflowOpen(false);
    setDialog(null);
    setNavOpen(false);
    if (!wide) setFeedbackOpen(false);
    setPromptOpen(true);
  }
  function addComment(scope: "file" | "section", anchor?: FeedbackAnchor) {
    const active = model.getActiveSection(state);
    if (!active) return;
    setCommentFocusId(review.feedback.add(active, scope, anchor));
    setFeedbackTab("file");
    setFeedbackOpen(true);
    setDialog(null);
    setNavOpen(false);
  }
  useEffect(() => {
    if (!focusAfterUndo.current) return;
    focusAfterUndo.current = false;
    const target =
      document.querySelector<HTMLElement>("#active-diff .diff-code") ||
      document.getElementById("review-content");
    target?.focus({ preventScroll: true });
  }, [state, review.canUndo]);
  useEffect(() => {
    const media = matchMedia("(max-width: 1023px)");
    const sync = () => {
      setMobile(media.matches);
      if (!media.matches) setNavOpen(false);
    };
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);
  useEffect(() => {
    setDetailsOpen(false);
    setExpanded(new Set());
  }, [workspace?.repo.path, workspace?.version]);
  useLayoutEffect(() => {
    const key = `ordiff.position.${workspace?.comparisonId || workspace?.repo.path}.${workspace?.version}.${state.activeId}`;
    const container = scrollRef.current;
    if (!container) return;
    try {
      const saved = JSON.parse(sessionStorage.getItem(key) || "null");
      container.scrollTop = saved?.top || 0;
      container.scrollLeft = saved?.left || 0;
    } catch {
      container.scrollTop = 0;
    }
    return () => {
      try {
        sessionStorage.setItem(
          key,
          JSON.stringify({
            top: container.scrollTop,
            left: container.scrollLeft,
          }),
        );
      } catch {
        /* session-only navigation */
      }
    };
  }, [state.activeId, workspace?.version, workspace?.comparisonId]);
  useEffect(() => {
    if (focusSearch) {
      searchRef.current?.focus();
      setFocusSearch(false);
    }
  }, [focusSearch, navOpen]);
  function closeDialogs() {
    setOverflowOpen(false);
    setDialog(null);
    setNavOpen(false);
  }
  function openDialog(kind: DialogKind) {
    setOverflowOpen(false);
    setNavOpen(false);
    setFeedbackOpen(false);
    setPromptOpen(false);
    setDialog(kind);
  }
  const navigate = useCallback((action: ReviewAction) => {
    closeDialogs();
    review.navigate(action);
  }, [review.navigate]);
  function restart() {
    review.restart();
    setDetailsOpen(false);
    setExpanded(new Set());
  }
  function continueReview() {
    if (model.getReviewStatus(state) === "complete") openDialog("summary");
    else review.markAndContinue();
  }
  useEffect(() => {
    function keyboard(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        overflowOpen ||
        document.querySelector("dialog[open]")
      )
        return;
      if (
        (event.metaKey || event.ctrlKey) &&
        event.shiftKey &&
        event.key.toLowerCase() === "k"
      ) {
        event.preventDefault();
        if (repositoryTrigger.current) {
          repositoryTrigger.current.focus({ preventScroll: true });
          repositoryTrigger.current.click();
        } else {
          openDialog("repository");
        }
        return;
      }
      if (repositoryTrigger.current?.getAttribute("aria-expanded") === "true")
        return;
      if (
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === "k" &&
        workspace &&
        !promptOpen &&
        !(feedbackOpen && !wide) &&
        !dialog
      ) {
        event.preventDefault();
        const isMobile = matchMedia("(max-width: 1023px)").matches;
        setDialog(null);
        setMobile(isMobile);
        setNavOpen(isMobile);
        if (!isMobile && sidebarCollapsed) updateSidebarCollapsed(false);
        setFocusSearch(true);
        return;
      }
      const target = event.target instanceof Element ? event.target : null;
      if (
        event.altKey ||
        dialog ||
        promptOpen ||
        (feedbackOpen && !wide) ||
        navOpen ||
        target?.closest("input, textarea, select, [contenteditable]")
      )
        return;
      if (event.metaKey || event.ctrlKey) {
        if (!workspace || mobile || event.shiftKey || event.key.toLowerCase() !== "b")
          return;
        event.preventDefault();
        if (!event.repeat) updateSidebarCollapsed(!sidebarCollapsed);
        return;
      }
      if (event.key === "?") {
        event.preventDefault();
        openDialog("help");
      }
      if (
        !workspace ||
        !model.getActiveSection(state) ||
        (model.getReviewStatus(state) !== "reviewing" && !state.revisit)
      )
        return;
      if (event.key.toLowerCase() === "d") {
        event.preventDefault();
        if (!event.repeat) deferTrigger.current?.click();
        return;
      }
      if (event.key.toLowerCase() === "r") {
        event.preventDefault();
        if (!event.repeat) continueReview();
      }
      if (event.key.toLowerCase() === "j") {
        event.preventDefault();
        navigate({ type: "next" });
      }
      if (event.key.toLowerCase() === "k") {
        event.preventDefault();
        navigate({ type: "previous" });
      }
    }
    document.addEventListener("keydown", keyboard);
    return () => document.removeEventListener("keydown", keyboard);
  });
  const sidebar = workspace && (
    <Sidebar
      review={review}
      searchRef={searchRef}
      navigate={navigate}
      openMcp={() => openDialog("mcp")}
      openSummary={() => openDialog("summary")}
      closeNavigation={() => setNavOpen(false)}
      visible={navigationVisible}
    />
  );
  const feedbackPanel = workspace && (
    <FeedbackPanel
      review={review}
      tab={feedbackTab}
      setTab={setFeedbackTab}
      close={() => {
        setFeedbackOpen(false);
        if (wide)
          document
            .querySelector<HTMLButtonElement>(".feedback-toggle")
            ?.focus();
      }}
      addComment={addComment}
      focusId={commentFocusId}
      buildPrompt={buildPrompt}
    />
  );
  return (
    <>
      <a className="skip-link" href="#review-content">
        Skip to changes
      </a>
      <div
        className={`app-shell ${workspace ? "" : "onboarding-mode"} ${feedbackOpen && wide ? "has-feedback" : ""}`}
      >
        {!mobile && sidebar}
        <main className="workspace">
          <div className="workspace-header">
            <Toolbar
              repositoryTrigger={repositoryTrigger}
              navigationTrigger={navigationTrigger}
              review={review}
              mobile={mobile}
              navigationVisible={navigationVisible}
              feedbackOpen={feedbackOpen}
              wide={wide}
              overflowOpen={overflowOpen}
              setOverflowOpen={setOverflowOpen}
              toggleNavigation={() => {
                setOverflowOpen(false);
                if (mobile) {
                  setFeedbackOpen(false);
                  setNavOpen(true);
                } else {
                  updateSidebarCollapsed(!sidebarCollapsed);
                }
              }}
              toggleFeedback={() => {
                setOverflowOpen(false);
                setDialog(null);
                setNavOpen(false);
                setFeedbackOpen((value) => !value);
              }}
              buildPrompt={buildPrompt}
              openDialog={openDialog}
            />
            {workspace?.cycle && <CycleToolbar review={review} />}
          </div>
          <div className="review-scroll" ref={scrollRef}>
            <div id="review-content" tabIndex={-1}>
              {workspace ? (
                <ReviewContent
                  review={review}
                  revealAnchor={revealAnchor}
                  onReveal={clearReveal}
                  detailsOpen={detailsOpen}
                  setDetailsOpen={setDetailsOpen}
                  expanded={expanded}
                  toggleContext={toggleContext}
                  openRepository={() => openDialog("repository")}
                  restart={restart}
                  addComment={addComment}
                  buildPrompt={buildPrompt}
                />
              ) : (
                <Onboarding review={review} />
              )}
            </div>
          </div>
          <div className="review-footer-slot">
            <div
              className={`toast ${review.toast || review.canUndo ? "visible" : ""}`}

              role="status"
              aria-live="polite"
            >
              <span>
                {review.toast ||
                  (review.undo ? `Section ${review.undo.kind}.` : "")}
              </span>
              {review.canUndo && (
                <Button
                  variant="link"
                  onClick={() => {
                    focusAfterUndo.current = true;
                    review.undoLastMark();
                  }}
                >
                  Undo
                </Button>
              )}
            </div>
            <ReviewFooter
              review={review}
              deferTrigger={deferTrigger}
              navigate={navigate}
              onContinue={continueReview}
            />
          </div>
        </main>
        {wide && (
          <FeedbackRail open={feedbackOpen}>{feedbackPanel}</FeedbackRail>
        )}
      </div>
      {!wide && (
        <NativeDialog
          open={feedbackOpen && !promptOpen}
          onClose={() => setFeedbackOpen(false)}
          label="Review feedback"
          className="feedback-drawer"
          id="feedback-dialog"
        >
          {feedbackPanel}
        </NativeDialog>
      )}
      {workspace && (
        <PromptBuilder
          key={review.feedback.key}
          review={review}
          open={promptOpen}
          close={() => setPromptOpen(false)}
        />
      )}
      <NativeDialog
        id="navigation-dialog"
        className="navigation-dialog"
        open={mobile && navOpen}
        onClose={() => setNavOpen(false)}
        label="Review navigation"
      >
        <div className="navigation-content">{mobile && sidebar}</div>
      </NativeDialog>
      <AppDialog
        kind={dialog}
        close={() => setDialog(null)}
        review={review}
        openRepository={() => openDialog("repository")}
        navigate={navigate}
        buildPrompt={buildPrompt}
      />
    </>
  );
}
