import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";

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
