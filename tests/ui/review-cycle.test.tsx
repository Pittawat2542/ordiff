import { fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import { sample, serveWelcome } from "./sample";

beforeEach(serveWelcome);

test("sample review demonstrates previous passes, deferred work and addressed line feedback", async () => {
  await sample();
  fireEvent.click(
    screen.getByRole("button", { name: "Explore a review cycle" }),
  );
  const dialog = screen.getByRole("dialog", { name: "Example review cycle" });
  expect(
    within(dialog).getByText("Pass 1 · Previous snapshot"),
  ).toBeInTheDocument();
  expect(
    within(dialog).getByText("Addressed · Awaiting your verification"),
  ).toBeInTheDocument();
  expect(within(dialog).getByText("Pending plan proposal")).toBeInTheDocument();
});

test("line comments capture the selected revision and reveal the range only once", async () => {
  await sample();
  fireEvent.click(
    screen.getAllByRole("button", { name: /Select after line/ })[0],
  );
  const selection = () =>
    screen.queryByRole("button", { name: "Comment on selected lines" });
  fireEvent.click(selection()!);
  expect(screen.getByText(/Captured after/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "View referenced code" }));
  expect(selection()).toBeInTheDocument();
  fireEvent.keyDown(document.body, { key: "j" });
  fireEvent.keyDown(document.body, { key: "k" });
  expect(selection()).toBeNull();
});
