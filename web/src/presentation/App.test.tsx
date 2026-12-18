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

  const heading = screen.getByRole("heading", { level: 1 });
  expect(heading.textContent).toBe("FixFrame");
  expect(screen.getByRole("textbox").getAttribute("placeholder")).toBe(
    "What broke?",
  );
  expect(screen.getByRole("button", { name: "Dripping faucet" })).toBeTruthy();
});
