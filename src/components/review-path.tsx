import { useEffect, useRef } from "react";
import { Icon, roleIcons } from "../icons";
import type { ReviewController } from "../hooks/use-review";
import type { ReviewSection } from "../types";
import { Button } from "./ui/button";

export function ReviewPath({
  review,
  sections,
  activeId,
}: {
  review: ReviewController;
  sections: ReviewSection[];
  activeId: string;
}) {
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const step = current.current;
    const path = step?.parentElement;
    // Reveal off-screen steps without moving the restored code scroll position.
    if (!step || !path || path.scrollWidth <= path.clientWidth) return;
    const box = step.getBoundingClientRect();
    const viewport = path.getBoundingClientRect();
    const offset =
      Math.min(0, box.left - viewport.left - 4) ||
      Math.max(0, box.right - viewport.right + 4);
    path.scrollLeft += offset;
  }, [activeId, sections]);
  const reviewed = review.model.reviewedSet(review.state);
  const roles = new Map<string, number>();
  for (const section of sections) {
    roles.set(section.role, (roles.get(section.role) || 0) + 1);
  }
  return (
    <nav className="review-path" aria-label="Current review path">
      {sections.map((section, index) => {
        const active = section.id === activeId;
        const done = reviewed.has(section.id);
        const label =
          roles.get(section.role) === 1
            ? section.role
            : section.path.split("/").pop();
        return (
          <Button
            key={section.id}
            variant="unstyled"
            ref={active ? current : undefined}
            aria-current={active ? "step" : undefined}
            aria-label={`Step ${index + 1}, ${section.role}, ${section.path}${done ? ", reviewed" : ""}`}
            title={section.path}
            onClick={() => review.dispatch({ type: "section", id: section.id })}
          >
            <Icon name={done ? "check" : roleIcons[section.role] || "file"} />
            <span>{label}</span>
          </Button>
        );
      })}
    </nav>
  );
}
