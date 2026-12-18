import { expect, test } from "vitest";
import { matchesPart } from "./parts";

test.each([
  ["kitchen faucet replacement cartridge", "Ceramic Cartridges", true],
  ["cartridges", "Universal cartridge", true],
  ["faucet cartridge", "Generic repair kit", false],
  ["faucet cartridge", "Delta repair kit", true],
  ["faucet cartridge", "Faucet kit", true],
  ["cartridge", "Moen tub spout", false],
  ["cartridge", "CartridgeCase", false],
  ["replacement cabinet pull", "Cabinet pulls", true],
  ["replacement cabinet pull", "Faucet repair kit", false],
  ["plug-in night lights for GFCI outlets", "Plug-in night light", true],
  ["plug-in night lights for GFCI outlets", "Rechargeable night light", true],
  ["plug-in night lights for GFCI outlets", "Waterproof plug", false],
  ["35mm faucet cartridge", "35 mm Ceramic Cartridge", true],
  ["faucet cartridge 35 mm", "Ceramic cartridge", true],
  ["kitchen faucet", "Kitchen mixer tap", true],
  ["brass hinges", "Brass hinge", true],
  ["door latch", "Cabinet latches", true],
] as const)("filters %s against %s", (query, title, expected) => {
  expect(matchesPart(query, title)).toBe(expected);
});
