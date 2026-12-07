export const fixtures = [
  {
    name: "reports a console.log left in code",
    seed: { "src/app.ts": "const a = 1;\nconsole.log(a);\n" },
    expected: [{ rule: "console-log-left-in-code", file: "src/app.ts", line: 2 }],
  },
  {
    name: "reports each console.log in a file at its own line",
    seed: { "src/app.ts": "console.log('start');\nconst a = 1;\nconsole.log(a);\n" },
    expected: [
      { rule: "console-log-left-in-code", file: "src/app.ts", line: 1 },
      { rule: "console-log-left-in-code", file: "src/app.ts", line: 3 },
    ],
  },
  {
    name: "a leveled logger is not flagged",
    seed: { "src/app.ts": "logger.info('structured');\n" },
    expected: [],
  },
  {
    name: "another console method is not flagged",
    seed: { "src/app.ts": "console.error(new Error('boom'));\n" },
    expected: [],
  },
];
