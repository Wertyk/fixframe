// The keys are also the validator's vocabulary. Adding a check requires a
// concrete instruction for the single repair round.
export const sentences = {
  parse:
    "Write one complete assignment per line with balanced quotes and brackets and no stray text.",
  duplicateStatement:
    "Keep one assignment per name and give different statements distinct names.",
  missingReference:
    "Define every referenced name or correct the reference to match its definition.",
  orphanedStatement:
    "Reference every needed statement from the screen and delete unused statements.",
  componentArguments:
    "Match each component's positional arguments to the types and order in its signature.",
  root: "Define exactly one RepairScreen as root with a title and a list of child names.",
  componentReferences:
    "List every child component once by name in root, with no inline calls, nested lists, queries or data.",
  stopOnly:
    "Keep only root and one named StopScreen child and remove all other components, queries and state.",
  stopReason: "Give StopScreen a nonempty reason as its first argument.",
  stopHazard:
    "Use gas, carbon_monoxide, fire, electricity or structure as the second StopScreen argument.",
  noMutation: "Remove all Mutation calls and use only read-only queries.",
  state:
    "Use only $safe initialized to false and $part, $quote and $hour initialized to null, or omit their declarations.",
  queryStatement:
    "Assign each Query directly to its own name with exactly three arguments and no refresh interval.",
  queryDefault: "Use exactly {items: []} as the third argument of each Query.",
  queryTool:
    "Use only video_moments, find_parts or find_pros as a quoted Query tool name.",
  videoArguments:
    "Give video_moments a nonblank task and a steps reference to 1 to 6 nonblank strings of 1 to 160 characters each.",
  partsArguments: "Give find_parts only a query string in its argument object.",
  prosArguments:
    "Give find_pros only a nonblank trade string of at most 60 characters and omit location.",
  videoSource:
    "Pass the named video_moments query's items field as the second RepairSteps argument.",
  partsSource:
    "Pass the named find_parts query's items field as the first argument of PartsList and DiyOrPro.",
  prosSource: "Pass the named find_pros query's items field to ProList.",
  unusedQuery: "Delete each query whose items no component uses.",
  electricalScope:
    "Remove instructions for electrical, gas supply or structural work from all visible text, omit parts and DIY comparisons for that work and refer it to a licensed professional.",
  singleGate: "Combine safety checks into one SafetyGate.",
  gateHazard: "Set the SafetyGate hazard to water, electricity or general.",
  checks: "Give SafetyGate a nonempty list of distinct, nonblank checks.",
  diagnosisOptions: "Limit each Diagnosis option to 200 characters.",
  gateBeforeSteps:
    "Include one SafetyGate and list it before every RepairSteps component in root.",
  sharedSafe:
    "Bind SafetyGate and every RepairSteps to the same $safe variable, initially false or undeclared.",
  sameSteps:
    "Use the same named list of step strings for RepairSteps and the steps argument of video_moments.",
  sameParts:
    "Include PartsList and pass the same find_parts query's items field to both PartsList and DiyOrPro.",
  partBinding: "Bind the selected part in PartsList and DiyOrPro to $part.",
  moneyBindings:
    "Use $quote and $hour in that order as the second and third arguments of DiyOrPro.",
  literalText:
    "Use literal strings for visible text and remove prices, ratings, review counts, durations and clock times.",
  unresolvedComponent:
    "Define each child as a separate named component with all required arguments and reference it directly from root.",
  unknownComponent:
    "Replace unsupported components with Diagnosis, SafetyGate, RepairSteps, PartsList, DiyOrPro, ProList or StopScreen.",
};

export type Violation = keyof typeof sentences;

export function describeProblems(violations: readonly Violation[]) {
  return violations.slice(0, 12).map((name) => sentences[name]);
}
