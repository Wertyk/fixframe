// Store queries are short English noun phrases. Ignore trailing fit details
// such as "for a kitchen faucet" and dimensions such as "35 mm".
function words(text: string) {
  return text.toLowerCase().match(/[a-z]+/g) ?? [];
}

function plural(word: string) {
  if (/[^aeiou]y$/.test(word)) return `${word.slice(0, -1)}ies`;
  return word + (/(?:s|x|z|ch|sh)$/.test(word) ? "es" : "s");
}

const faucetBrands = new Set([
  "delta",
  "peerless",
  "moen",
  "kohler",
  "pfister",
  "grohe",
  "hansgrohe",
]);

export function matchesPart(query: string, title: string) {
  const phrase = query
    .replace(/\b\d+(?:\.\d+)?[ -]?(?:mm|cm|inches|inch|in|pack)\b/gi, " ")
    .split(/\s+(?:for|with|in|by|fits?)\s+/i, 1)[0];
  const noun = words(phrase ?? "").at(-1);
  if (!noun) return false;
  const tokens = words(title);
  const sameNoun = (word: string) =>
    word === noun || word === plural(noun) || plural(word) === noun;
  if (tokens.some(sameNoun)) return true;
  if (["tap", "faucet"].some(sameNoun))
    return tokens.some((word) => /^(?:tap|faucet)s?$/.test(word));
  return (
    (noun === "cartridge" || noun === "cartridges") &&
    tokens.some((word) => word === "kit" || word === "kits") &&
    (tokens.some((word) => /^faucets?$/.test(word) || faucetBrands.has(word)) ||
      /\b(?:american standard|glacier bay)\b/i.test(title))
  );
}
