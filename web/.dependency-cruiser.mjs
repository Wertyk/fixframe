export default {
  allowedSeverity: "error",
  allowed: [
    { from: {}, to: { path: "^node_modules/" } },
    {
      from: { pathNot: "^src/(domain|application)/" },
      to: { dependencyTypes: ["core"] },
    },
    { from: { path: "^src/main\\.tsx$" }, to: {} },
    { from: { path: "^src/domain/" }, to: { path: "^src/domain/" } },
    {
      from: { path: "^src/application/" },
      to: { path: "^src/(application|domain)/" },
    },
    {
      from: { path: "^src/infrastructure/" },
      to: { path: "^src/(infrastructure|application|domain)/" },
    },
    {
      from: { path: "^src/presentation/" },
      to: { path: "^src/(presentation|application|domain)/" },
    },
  ],
  forbidden: [
    {
      name: "no-frameworks-in-core",
      severity: "error",
      from: { path: "^src/(domain|application)/" },
      to: { path: "(^|/)node_modules/(react|react-dom|zod|@openuidev)(/|$)" },
    },
    {
      name: "no-cycles",
      severity: "error",
      from: {},
      to: { circular: true },
    },
    {
      name: "no-unresolved",
      severity: "error",
      from: {},
      to: { couldNotResolve: true },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    tsConfig: { fileName: "tsconfig.json" },
    tsPreCompilationDeps: true,
  },
};
