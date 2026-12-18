import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { createRepair } from "../application/repair";
import { App } from "./App";

test("renders the FixFrame heading", () => {
  const repair = createRepair(
    async function* () {
      yield { type: "done" };
    },
    async () => ({ items: [], receipts: [] }),
    {
      merge: (program) => program,
      patchStop: () => null,
      preview: () => null,
      validate: () => ({ kind: "invalid", approved: [], violations: ["root"] }),
    },
  );
  render(<App repair={repair} />);

  expect(document.querySelectorAll(".features .repair-card")).toHaveLength(4);
  expect(screen.getByText("about a second")).toBeTruthy();
  expect(
    screen.getByText(
      "from about $0.006 of data per repair; cached repeats cost $0",
    ),
  ).toBeTruthy();
  expect(document.body.textContent).not.toMatch(
    /under a second|0\.9\s*s|the second it shows|Each step jumps/,
  );
  const heading = screen.getByRole("heading", { level: 1 });
  expect(screen.getByText("FixFrame")).toBeTruthy();
  expect(heading.textContent).toBe("Say what broke.Get the repair screen.");
  expect(screen.getByRole("textbox").getAttribute("placeholder")).toBe(
    "My kitchen faucet drips even when it’s off",
  );
  expect(screen.getByRole("button", { name: "Dripping faucet" })).toBeTruthy();
});
