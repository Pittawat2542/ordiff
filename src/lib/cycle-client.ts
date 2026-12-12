import type { Workspace, WorkspaceResponse } from "../types";
export async function cycleRequest<T = unknown>(
  workspace: Workspace,
  action: string,
  input: Record<string, unknown> = {},
  signal?: AbortSignal,
): Promise<WorkspaceResponse & { result: T }> {
  const response = await fetch("/api/cycle", {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      repositoryId: workspace.repositoryId,
      comparisonId: workspace.comparisonId,
      knownSnapshotId: workspace.version,
      action,
      input: {
        ...input,
        clientMutationId: input.clientMutationId ?? crypto.randomUUID(),
        resetId: workspace.cycle?.resetId ?? null,
      },
    }),
  });
  const data = await response.json();
  if (!response.ok)
    throw Object.assign(
      new Error(data.message || data.error || "Could not save this change."),
      { status: response.status, current: data.current },
    );
  if (data.reviewUpdate) {
    if (data.reviewUpdate.version !== workspace.version)
      throw new Error("The review changed. Refresh to load the latest diff.");
    data.workspace = { ...workspace, ...data.reviewUpdate };
  }
  return data;
}
