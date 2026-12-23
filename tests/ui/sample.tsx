import { fireEvent, render, screen } from "@testing-library/react";
import { vi } from "vitest";
import { App } from "../../src/App";
import { json } from "./setup";

export const config = {
  mcpServers: {
    ordiff: {
      command: "node",
      args: ["/ordiff/server/mcp.js"],
      env: { ORDIFF_URL: "http://127.0.0.1:5173" },
    },
  },
};

export function serveWelcome() {
  vi.stubGlobal("fetch", vi.fn(async () => json({
    revision: 0,
    workspace: null,
    defaultPath: "/tmp/real-repo",
    mcpConfig: config,
  })));
}

export async function sample() {
  const view = render(<App />);
  await screen.findByDisplayValue("/tmp/real-repo");
  fireEvent.click(
    screen.getByRole("button", { name: /Try the sample review/ }),
  );
  await screen.findByRole("region", { name: /code diff$/ });
  return view;
}
