import "@testing-library/jest-dom/vitest";
import type { ReviewCycle, Workspace } from "../../src/types";
import { afterEach, beforeEach, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";

export const json = (data: unknown, status = 200) => Response.json(data, { status });

export function serve(workspace: Workspace) {
  vi.stubGlobal("fetch", vi.fn(async () => json({ revision: 1, workspace })));
}

export function pendingResponse() {
  let release!: (response: Response) => void;
  const promise = new Promise<Response>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

export function emptyCycle(snapshotId: string, passId: string): ReviewCycle {
  return {
    pass: {
      id: passId,
      snapshotId,
      previousPassId: null,
      createdAt: "",
      decisions: {},
      checks: {},
      groups: [],
      planRevision: 0,
      planHistory: [],
    },
    feedback: { comments: [], general: "", revision: 0 },
    latestSnapshotId: snapshotId,
    history: [],
    proposals: [],
    batches: [],
    reports: [],
    changes: { matches: {}, removed: [] },
    previousDecisions: {},
    storage: { bytes: 0, snapshots: 1 },
  };
}

export async function openRepositorySettings() {
  fireEvent.click(await screen.findByRole("button", { name: /^Switch repository:/ }));
  fireEvent.click(screen.getByRole("button", { name: "Manage repositories…" }));
}

// jsdom has no EventSource; only the network boundary is replaced.
class TestEventSource {
  static clients = new Set<TestEventSource>();
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) { TestEventSource.clients.add(this); }
  close() { TestEventSource.clients.delete(this); }
}
export function emitRevision(revision: number, resource: Record<string, unknown> = {}) {
  for (const client of TestEventSource.clients)
    client.onmessage?.(new MessageEvent("message", { data: JSON.stringify({ revision, ...resource }) }));
}
beforeEach(() => { vi.stubGlobal("EventSource", TestEventSource); });

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});
HTMLDialogElement.prototype.showModal = function () {
  this.open = true;
};
HTMLDialogElement.prototype.close = function () {
  this.open = false;
  this.dispatchEvent(new Event("close"));
};
HTMLElement.prototype.scrollIntoView = vi.fn();

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
