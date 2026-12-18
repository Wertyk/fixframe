// A panel door gives access to the breakers. The cover and dead front
// protect the interior and must stay in place.
const enclosure =
  /\b(?:(?:cover|face|wall) ?plates?|dead ?fronts?|junction box(?:es)?|panels?(?:'s)? (?:front |inner )?(?:covers?|interiors?|insides?)|(?:inside|inner|interior) panels?)\b/;
const coverOfEquipment =
  /\b(?:covers?|inside|interior) (?:from|off|of|on) (?:\w+ )*(?:panels?|outlets?|receptacles?|switch(?:es)?|fixtures?)\b/;
export const conductor =
  /\b(?:wires?|wiring|cables?|terminals?|neutrals?|bus ?bars?|conductors?)\b/;

// Keep "replace the bulb in the fixture" and "pull the plug out of the
// outlet" scoped to the bulb and plug. Also distinguish "outlet tester",
// "fixture bulb" and "breaker panel" from the parts they refer to.
const location =
  /\b(?:from|out of|(?<!plug )in|into|on|at|near|by|with|to|for)\b/;
const device =
  /\b(?:outlets?|receptacles?|sockets?|switch(?:es)?|fixtures?)\b(?!(?:'s)? (?:testers?|(?:light ?)?bulbs?)\b)/;
const protection = /\b(?:breakers?|fuses?)\b(?! (?:panels?|box(?:es)?)\b)/;

export function fixedEquipment(text: string) {
  const [object = ""] = text.split(location, 1);
  return device.test(object) || protection.test(object);
}

export function checking(text: string) {
  return (
    /^ (?:the )?circuits?(?:$| (?:for|which|that|with|or)\b)/.test(text) ||
    (conductor.test(text) &&
      (!text.startsWith(" for ") ||
        /\b(?:voltage|current|continuity)\b/.test(text)))
  );
}

export const electricalRules: [RegExp, (text: string) => boolean][] = [
  [
    /\b(?:prob(?:e[sd]?|ing)|measur(?:e[sd]?|ing)|meter(?:s|ed|ing)?)\b/g,
    (text) => conductor.test(text) || /\bvolt(?:age)?s?\b/.test(text),
  ],
  [
    /(?<!the )\bwir(?:e|ing)(?: in)?\b/g,
    (text) =>
      fixedEquipment(text) || /\b(?:gfcis?|gfis?|afcis?|dimmers?)\b/.test(text),
  ],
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
  [/\bcheck(?:s|ed|ing)?\b/g, checking],
  [
    /\b(?:(?:install|add|bypass)(?:s|ed|ing)?|replac(?:e[sd]?|ing)|swap(?:s|ped|ping)?|refit(?:s|ted|ting)?)\b/g,
    fixedEquipment,
  ],
];

export function normalize(text: string) {
  return (
    text
      .toLowerCase()
      .replace(/’/g, "'")
      .replace(/[\s\u2010-\u2014-]+/g, " ")
      // A shared noun may follow the safe utility, as in "gas and water lines".
      .replace(
        /\b(gas|propane|butane|methane|lpg) (and|or) ((?:the )?water ((?:supply )?\w+))\b/g,
        "$1 $4 $2 $3",
      )
  );
}

export function allowedPart(query: string) {
  // Remove only the accessory phrase so "GFCI tester and GFI" still fails.
  const part = normalize(query)
    .replace(/\bfaucet cartridge switch(?:es)?\b/g, "faucet cartridge")
    .replace(
      /\b((?:light ?)?bulbs?|testers?|night ?lights?) (?:for|in) (?:the |a |an )?(?:(?:light |ceiling |wall |gfci |gfi |afci )?(?:fixtures?|outlets?|receptacles?|sockets?)|gfcis?|gfis?|afcis?|dimmers?|breakers?)\b/g,
      "$1",
    )
    .replace(
      /\b(?:gfci |gfi |afci )?(?:plug in )?(?:(?:fixtures?|outlets?|receptacles?|sockets?) )?(?:testers?|night ?lights?)\b/g,
      "",
    );
  return (
    !/\b(?:gfcis?|gfis?|afcis?|dimmers?|breakers?)\b/.test(part) &&
    !device.test(part) &&
    !protection.test(part) &&
    !conductor.test(part)
  );
}
