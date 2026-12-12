import { publicationInput } from "../shared/prompt.js";
import { feedbackFiles } from "../src/feedback.ts";
import { buildPrompt } from "../src/prompt.ts";

// Exercise the same preview boundary as PromptBuilder without a browser.
export function preview(workspace, commentIds, includeGeneral = false) {
  const feedback = workspace.cycle.feedback;
  const selected = feedback.comments.filter((c) => commentIds.includes(c.id));
  const files = feedbackFiles({ ...feedback, comments: selected });
  const markdown = buildPrompt(
    workspace,
    { ...feedback, comments: selected },
    {
      paths: files.map((f) => f.path),
      includeGeneral,
      includeResolved: true,
    },
  );
  return publicationInput(
    workspace,
    workspace.cycle,
    feedback,
    files.flatMap((f) => f.comments),
    includeGeneral,
    markdown,
  );
}
