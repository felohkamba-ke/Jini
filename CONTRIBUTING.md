# Contributing

- Plain JavaScript (ES modules), Node 22, no runtime dependencies. Do not add any without a strong reason.
- Run `node --test tests/*.test.js`. All tests must pass.
- Every new tool goes through `Agent.callTool` and declares its `risk`. Anything that sends data out is `external` and must always ask.
- Add a test with each change. Use made-up data only.
- Only copy code that is MIT or Apache-2.0, after reading its LICENSE, and add it to `docs/CREDITS.md`. Never copy GPL or source-available code.
- When you change files the app loads, bump `src/version.js`, `package.json` and `sw.js` together (a test checks this).
