import reasons from "./reasons.json" with { type: "json" };

export { reasons };
export type Hazard = keyof typeof reasons;

// Priority is independent of the order in which the model lists warnings.
export const hazards = [
  "gas",
  "carbon_monoxide",
  "fire",
  "electricity",
  "structure",
] as const satisfies readonly Hazard[];

export function isHazard(value: unknown): value is Hazard {
  return typeof value === "string" && Object.hasOwn(reasons, value);
}

export function strongest(...values: unknown[]) {
  return hazards.find((kind) => values.includes(kind));
}
