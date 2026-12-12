import type { ReviewController } from "../hooks/use-review";
import { Icon, roleIcons } from "../icons";
import { changeCounts } from "../lib/diff";
import { groups, sections } from "../sample-data";
import { RepositoryChooser } from "./repository-chooser";
import { TextDiffLink } from "./text-diff-link";
import { Button } from "./ui/button";

// Use the same change and reading order as the built-in review. The preview
// stays independent of the full diff renderer and its syntax grammars.
const sample = groups[0].sections.map((id) =>
  sections.find((s) => s.id === id)!,
);
const [start] = sample;
const counts = changeCounts([start]);

function SamplePreview({ open }: { open: () => void }) {
  return (
    <Button
      variant="unstyled"
      className="sample-preview"
      onClick={open}
    >
      <span className="sample-art" aria-hidden="true">
        <svg className="sample-traces" viewBox="0 0 520 360" fill="none">
          <path d="M-5 257h42q22 0 22-22v-78q0-22 22-22h374q18 0 18-18V66q0-22 22-22h32" />
          <path d="M-8 54h50q21 0 21 21v20q0 20 20 20h333q22 0 22 22v166q0 20 20 20h66" />
          <circle cx="34" cy="257" r="5" />
          <circle cx="473" cy="81" r="5" />
          <circle cx="63" cy="80" r="5" />
          <circle cx="486" cy="323" r="5" />
        </svg>
        <span className="sample-sheet">
          <span className="sample-filename">
            <Icon name="code" />
            <span>{start.path}</span>
            <b>+{counts.add}</b>
            <b>−{counts.remove}</b>
          </span>
          <span className="sample-source" translate="no">
            {start.lines
              ?.filter((line) => !line.extra)
              .map((line) => (
                <span key={`${line.old}:${line.new}`} className={line.type}>
                  <span>{line.new ?? line.old}</span>
                  <span>
                    {line.type === "add"
                      ? "+"
                      : line.type === "remove"
                        ? "−"
                        : ""}
                  </span>
                  <code>{line.text}</code>
                </span>
              ))}
          </span>
          <span className="sample-path">
            {sample.map((section) => (
              <span key={section.id}>
                <Icon name={roleIcons[section.role]} />
                {section.role}
              </span>
            ))}
          </span>
        </span>
      </span>
      <span className="sample-invite">
        <span>
          Try the sample review <Icon name="arrow" />
        </span>
        <small>
          {groups.length} behaviors · {sections.length} sections
        </small>
      </span>
    </Button>
  );
}

export function Onboarding({ review }: { review: ReviewController }) {
  return (
    <section className="onboarding">
      <div className="welcome-start">
        <h1>Follow the change.</h1>
        <p className="welcome-description">
          Open a local Git repository to review changes, leave comments and
          build a prompt for your agent.
        </p>
        <RepositoryChooser review={review} />
        <div className="welcome-secondary">
          <span>Comparing snippets?</span>
          <TextDiffLink />
        </div>
      </div>
      <SamplePreview open={review.startDemo} />
    </section>
  );
}
