import { feedbackFiles, formatPrompt } from "../shared/prompt.js";
import type { FeedbackState, Workspace } from "./types";

export function buildPrompt(
  workspace: Workspace,
  state: FeedbackState,
  selection: {
    paths: string[];
    includeGeneral: boolean;
    includeResolved?: boolean;
  },
) {
  const paths = new Set(selection.paths);
  const files = feedbackFiles({
    comments: state.comments.filter(
      (c) => paths.has(c.path) && (selection.includeResolved || c.status !== "resolved"),
    ),
  });
  const general =
    selection.includeGeneral && state.general.trim() ? state.general : "";
  return formatPrompt(workspace, files, general);
}
