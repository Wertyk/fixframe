import { expect, test } from "vitest";
import rules from "../.dependency-cruiser.mjs";
import { validateDependency } from "../node_modules/dependency-cruiser/src/validate/index.mjs";

for (const layer of ["domain", "application"]) {
  test.each(["node:fs/promises", "node:sqlite", "path"])(
    `${layer} cannot import %s`,
    (name) => {
      const result = validateDependency(
        rules,
        { source: `src/${layer}/repair.ts` },
        {
          module: name,
          resolved: name,
          dependencyTypes: ["core"],
          coreModule: true,
        },
      );
      expect(result.valid).toBe(false);
    },
  );
}
