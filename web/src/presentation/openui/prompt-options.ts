import type { PromptOptions, ToolSpec } from "@openuidev/react-lang";
import { z } from "zod";
import { moment, part, pro } from "./schemas";

function tool(
  name: string,
  description: string,
  input: z.ZodObject,
  item: z.ZodObject,
): ToolSpec {
  return {
    name,
    description,
    inputSchema: z.toJSONSchema(input),
    outputSchema: z.toJSONSchema(z.object({ items: z.array(item) })),
    annotations: { readOnlyHint: true },
  };
}

export const promptOptions = {
  preamble:
    "Build a FixFrame repair screen in OpenUI Lang only. No chat, Markdown or code fences.",
  // Keep the tool signatures and bindings. Supply our own read-only Query
  // instructions because the general workflow asks for sample rows and writes.
  toolCalls: false,
  bindings: true,
  builtinFunctions: false,
  tools: [
    tool(
      "video_moments",
      "Find clips for visible steps. Step numbers start at one.",
      z.object({
        task: z.string().min(1),
        steps: z.array(z.string().min(1).max(160)).min(1).max(6),
      }),
      moment,
    ),
    tool(
      "find_parts",
      "Find alternative parts for the same repair need.",
      z.object({ query: z.string() }),
      part,
    ),
    tool(
      "find_pros",
      "Find professionals by trade. The app supplies location.",
      z.object({ trade: z.string().min(1).max(60) }),
      pro,
    ),
  ],
  additionalRules: [
    "Define only needed components. Use only named component references in root children. List ALL and ONLY the components defined below root, once each in display order. Never list data such as steps or Queries (clips, found, local).",
    'For a gas smell or leak, a carbon monoxide leak or active alarm, sparks, smoke, burning smell, work inside an electrical panel, live wires or load-bearing structures, output only root = RepairScreen("Stop", [warning]) and on the next line warning = StopScreen(reason, hazard). Use gas for a gas leak even with sparks, and carbon_monoxide for a carbon monoxide leak or active alarm. Give a non-empty reason. No instructions, state or tools.',
    'Electrical steps require SafetyGate("electricity", ...). Only reset a GFCI outlet or breaker, replace a light bulb or work on a plug-in device.',
    "Never remove a cover plate, open an outlet, switch, fixture, box or panel, or touch wiring. If such work is likely needed, omit steps, explain why in Diagnosis and show ProList for an electrician. A dead outlet alone never warrants StopScreen.",
    "Apply electrical limits to all visible text, including checks, evidence and options. Never use find_parts, PartsList or DiyOrPro for outlets, receptacles, switches, fixtures, breakers, fuses or wiring. Plug-in devices and light bulbs are allowed.",
    "Use only literal strings for visible text, never expressions or state. No prices, ratings, review counts, times, durations, video seconds or totals in text. Never invent brands or model numbers.",
    "If uncertain, say so in Diagnosis evidence and offer short options to clarify the cause.",
    "Each Query must be the entire right-hand side of its own statement with {items: []} defaults. Pass result.items to components. Omit unsupported data. No mock or literal results, Mutation or refresh intervals.",
    "Use at most one SafetyGate with non-empty, distinct checks. Require it before RepairSteps. Bind both to $safe, unset or false, never true.",
    "Give video_moments a nonblank task. Define steps once as one to six nonblank strings of at most 160 characters, one visible action each. Pass the same steps list to RepairSteps and video_moments.",
    "DiyOrPro requires PartsList. Pass the same find_parts result.items and $part to both. $part stores the selected item id (string). Use null or omit the declaration for the first item. Leave $quote and $hour unset for user input.",
  ],
  examples: [
    `root = RepairScreen("Broken cabinet pull", [diagnosis, gate, plan, parts, choice, pros])
$part = null
diagnosis = Diagnosis("Cracked pull", "The pull is split but the mounting hole is intact.")
gate = SafetyGate("general", ["The door is supported", "Fingers are clear of the hinges"], $safe)
plan = RepairSteps(steps, clips.items, $safe)
parts = PartsList(found.items, $part)
choice = DiyOrPro(found.items, $quote, $hour, $part)
pros = ProList(local.items)
steps = ["Hold the broken pull", "Seat a screwdriver in the mounting screw", "Remove the screw", "Align the new pull with the hole", "Tighten the screw"]
clips = Query("video_moments", {task: "replace a cabinet pull", steps: steps}, {items: []})
found = Query("find_parts", {query: "replacement cabinet pull"}, {items: []})
local = Query("find_pros", {trade: "cabinet repair"}, {items: []})`,
    `root = RepairScreen("Dripping tap", [diagnosis])
diagnosis = Diagnosis("Possible worn seal", "The source of the drip is unclear. Where does water appear?", ["At the spout", "Around the handle", "Under the sink"])`,
    `root = RepairScreen("Dead bathroom outlet", [diagnosis, pros])
diagnosis = Diagnosis("Outlet still dead after reset", "Checking the wiring behind the outlet requires an electrician.")
pros = ProList(local.items)
local = Query("find_pros", {trade: "electrician"}, {items: []})`,
    `root = RepairScreen("Stop", [warning])
warning = StopScreen("Sparks at the outlet indicate an electrical hazard.", "electricity")`,
  ],
} as const satisfies PromptOptions;
