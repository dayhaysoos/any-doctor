export const fixtures = [
  {
    name: "reports a TODO comment",
    seed: { "src/app.ts": "// TODO: ship it\n" },
    expected: [{ rule: "todo-comment-left-in-code", file: "src/app.ts", line: 1 }],
  },
  {
    name: "reports each TODO in a file at its own line",
    seed: { "src/app.ts": "// TODO: first\nconst a = 1;\n// TODO: second\n" },
    expected: [
      { rule: "todo-comment-left-in-code", file: "src/app.ts", line: 1 },
      { rule: "todo-comment-left-in-code", file: "src/app.ts", line: 3 },
    ],
  },
  {
    name: "clean code is not flagged",
    seed: { "src/app.ts": "const done = true;\n" },
    expected: [],
  },
  {
    name: "an identifier named todo and a FIXME comment are not flagged",
    seed: { "src/app.ts": "const todoList = [];\n// FIXME: later\n" },
    expected: [],
  },
];
