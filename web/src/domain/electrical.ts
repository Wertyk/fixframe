// A panel door gives access to the breakers. The cover and dead front
// protect the interior and must stay in place.
const enclosure =
  /\b(?:(?:cover|face|wall) ?plates?|dead ?fronts?|junction box(?:es)?|panels?(?:'s)? (?:front |inner )?(?:covers?|interiors?|insides?)|(?:inside|inner|interior) panels?)\b/;
const coverOfEquipment =
  /\b(?:covers?|inside|interior) (?:from|off|of|on) (?:\w+ )*(?:panels?|outlets?|receptacles?|switch(?:es)?|fixtures?)\b/;
const conductor =
  /\b(?:wires?|wiring|terminals?|neutrals?|bus ?bars?|conductors?)\b/;

// Keep "replace the bulb in the fixture" and "pull the plug out of the
// outlet" scoped to the bulb and plug. Also distinguish "outlet tester",
// "fixture bulb" and "breaker panel" from the parts they refer to.
const location =
  /\b(?:from|out of|(?<!plug )in|into|on|at|near|by|with|to|for)\b/;
const device =
  /\b(?:outlets?|receptacles?|sockets?|switch(?:es)?|fixtures?)\b(?!(?:'s)? (?:testers?|(?:light ?)?bulbs?)\b)/;
const protection = /\b(?:breakers?|fuses?)\b(?! (?:panels?|box(?:es)?)\b)/;

function fixedEquipment(text: string) {
  const [object = ""] = text.split(location, 1);
  return device.test(object) || protection.test(object);
}

const rules: [RegExp, (text: string) => boolean][] = [
  [
    /\b(?:(?:open|unscrew|pull)(?:s|ed|ing)?|remov(?:e[sd]?|ing)|(?:lift|pry)(?:s|ed|ing)? off|tak(?:e[sn]?|ing)(?=.*\boff\b))\b/g,
    (text) =>
      enclosure.test(text) ||
      coverOfEquipment.test(text) ||
      (/\bpanel to (?:access|expose)\b/.test(text) && conductor.test(text)) ||
      fixedEquipment(text),
  ],
  [
    /\b(?:touch(?:es|ed|ing)?|(?:connect|disconnect|reconnect|test|tighten|loosen)(?:s|ed|ing)?|mov(?:e[sd]?|ing)|strip(?:s|ped|ping)?|splic(?:e[sd]?|ing))\b/g,
    (text) => conductor.test(text),
  ],
  [
    /\bcheck(?:s|ed|ing)?\b/g,
    (text) =>
      conductor.test(text) &&
      (!text.startsWith(" for ") ||
        /\b(?:voltage|current|continuity)\b/.test(text)),
  ],
  [
    /\b(?:(?:install|add|bypass)(?:s|ed|ing)?|replac(?:e[sd]?|ing)|swap(?:s|ped|ping)?|refit(?:s|ted|ting)?)\b/g,
    fixedEquipment,
  ],
];

const pro =
  "(?:(?:an?|the|your) )?(?:licensed )?(?:electrician|pro|professional)";
const call = `(?:call|ask|contact|hire|get) ${pro}`;
const refusal = "(?:stop|leave it alone)";
const caution = `(?:${refusal}|${call})`;
const warning =
  /\b(?:not|never|don't|won't|rather than|instead of|avoid|without) (?:ever )?(?:(?:be|to|going to|plan to) )?(?:\w+ (?:.* )?or )?(?:(?:try|attempt)(?:ing)? to )?$|\bstop (?:trying|attempting) to $/;
const avoid =
  /\b(?:avoid|without|instead of|rather than|stop(?: short of)?) (?:\w+ing (?:.* )?(?:and|or) )?$/;
const delegate = new RegExp(
  String.raw`\b(?:${pro} (?:needs to|should|must|can)|${call} (?:in )?to|(?:you|we|i) need ${pro} to|(?:have|let) ${pro}) (?:\w+ (?:.* )?(?:and|or) )?(?:safely |ever )?$`,
);
const forHelp = new RegExp(String.raw`\b${call} for (?:help (?:with )?)?$`);
const needsPro = new RegExp(
  String.raw`\b(?:requires?|needs?|(?:should|must|can) be (?:left to|done by)) ${pro}\b`,
);
const leaveToPro = new RegExp(String.raw`\bleave .+ to ${pro}$`);
const stopBefore = new RegExp(String.raw`\b${refusal}$`);
const advice = new RegExp(String.raw`\b${caution}$`);
const response = new RegExp(String.raw`^(?:you should )?${caution}\b`);
const clauseBoundary =
  /([.,;:!?]|\b(?:then|but|before|after|if|while|(?:and|or) (?=you\b|i\b|we\b))\b|(?=\b(?:without|never|avoid|do not|don't|will not|won't)\b))/;

function conditional(parts: string[], index: number, before: string) {
  // Keep separators so that "if you need to ..., stop" works in either order.
  const previous = parts[index - 2] ?? "";
  const separator = parts[index - 1];
  if (separator === "before" && stopBefore.test(previous))
    return ["", "you ", "i ", "we "].includes(before);
  const following =
    parts[index + 1] === "," && response.test(parts[index + 2] ?? "");
  if (separator === "if" && (following || advice.test(previous)))
    return (
      /^(?:you|i|we) (?:need|have) to $/.test(before) ||
      (!before && /^\w+ing .+ is (?:needed|required)$/.test(parts[index] ?? ""))
    );
  return following && (before === "to " || before === "for ");
}

function warningLists(parts: string[]) {
  // Carry "never X, Y, or Z" only from a negated action, not "if reset won't work, ...".
  const warned = new Set<number>();
  for (let end = 2; end < parts.length; end += 2) {
    if (parts[end - 1] !== "," || !parts[end]?.startsWith("or ")) continue;
    let start = end - 2;
    while (
      start >= 2 &&
      parts[start - 1] === "," &&
      rules.some(([action]) => parts[start]?.search(action) === 0)
    )
      start -= 2;
    const first = parts[start] ?? "";
    if (
      rules.some(([action]) =>
        Array.from(first.matchAll(action)).some((match) =>
          warning.test(first.slice(0, match.index)),
        ),
      )
    ) {
      for (let i = start + 2; i <= end; i += 2) warned.add(i);
    }
  }
  return warned;
}

function allowedClause(parts: string[], index: number, listWarning: boolean) {
  const clause = parts[index] ?? "";
  for (const [action, target] of rules) {
    for (const match of clause.matchAll(action)) {
      const before = clause.slice(0, match.index);
      const after = clause.slice(match.index + match[0].length);
      if (!target(after.split(" and ", 1)[0] ?? "")) continue;
      if (listWarning && (!before || before === "or ")) continue;
      if (warning.test(before.split(" and ").at(-1) ?? "")) continue;
      if (delegate.test(before) && !/\b(?:yourself|on your own)\b/.test(after))
        continue;
      if (conditional(parts, index, before)) continue;
      // "Stop testing" and "stop trying to test" are warnings. "Stop to test" isn't.
      if (match[0].replace(/ off$/, "").endsWith("ing")) {
        if (avoid.test(before) || forHelp.test(before)) continue;
        // Only work named as a subject can "need a pro", never an imperative.
        if (
          (!before || /\b(?:and|or|leave) $/.test(before)) &&
          (needsPro.test(after) || leaveToPro.test(clause))
        )
          continue;
      }
      return false;
    }
  }
  return true;
}

function normalize(text: string) {
  return text
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/[\s-]+/g, " ");
}

export function allowedPart(query: string) {
  const part = normalize(query).replace(
    /\b((?:light ?)?bulbs?|testers?) (?:for|in) (?:the |a |an )?(?:light |ceiling |wall |gfci )?(?:fixtures?|outlets?|receptacles?|sockets?)\b/g,
    "$1",
  );
  return !device.test(part) && !protection.test(part) && !conductor.test(part);
}

export function electricalScope(text: unknown): boolean {
  if (Array.isArray(text)) return text.every(electricalScope);
  if (typeof text !== "string") return false;
  const parts = normalize(text)
    .split(clauseBoundary)
    .map((part) => part.trim());
  const warned = warningLists(parts);
  for (let index = 0; index < parts.length; index += 2) {
    if (!allowedClause(parts, index, warned.has(index))) return false;
  }
  return true;
}
