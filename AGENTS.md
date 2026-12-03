## Coding Style

- Vanilla JavaScript only: no TypeScript, minimal dependencies, minimal build steps (or minimal copy/paste)
  - Note: Astro is a reasonable build step and is acceptable for websites.
  - Note: If using Astro and dynamic server-side content is required, HTMX is the preferred client-side dynamic rendering library.
  - Note: Do not add dependencies for libraries that do simple jobs. Better to write our own implementation for e.g. ULIDs, loggers, etc. Only add dependencies where absolutely necessary.
- Code must be auditable and readable: all dependencies visible, no transpilation
- Functional programming style: factories over classes, const over let, comprehensions over loops, ternary over branching (except performance-critical DB ops)
- No classes, no `this`
- Code style is prettier.js but ADD trailing commas and REMOVE semicolons (see .prettierrc for details)
  - `.prettierrc` pins `printWidth: 120` to match the codebase (measured p99 = 156) - do not "fix" it to 80
  - Run `npx prettier --write` on files YOU touch only - never a whole-repo sweep mid-wave (half the repo predates the pin; a full reformat is a coordinated quiet-hour task, tracked in #219)
- Use CJS for backend, MJS for frontend.
- Use Node.js built-in testing framework instead of a 3rd-party framework
- Use `yarn` instead of `npm` (assume yarn is already globally installed)
- Naming: Always PascalCase (factories), SHOUT_CASE (app-level or module-level constants) or camelCase (everything else)
  - GOOD: `const bucketPrefix = foo` (camelCase variable)
  - GOOD: `const BucketDb = (config) => {...}` (PascalCase factory)
  - BAD: `const bucket_prefix = foo` (snake_case variable)
  - BAD: `function BucketDB (config) {...}` (Function statement instead of expression and bad `DB` instead of good `Db`)
- Reference imports without extensions e.g. `require('./foo')` instead of `require('./foo.js')`
- Bias towards shorter code files no longer than 100 lines
  - Make exceptions where reasonable e.g. a translation layer full of simple A -> B mapping functions is not reasonable to split up
  - When a code file is too long, convert to a folder with an `index.js` importing multiple sub-files e.g. `foo.js` becomes `foo/index.js`, `foo/bar.js` and `foo/baz.js` so as not to break existing imports (because `require(./foo)` still works before and after)
  - **A folder conversion MUST delete the old `foo.js`** - Node resolves `require('./foo')` to `foo.js` OVER `foo/index.js`, so leaving the old file in place shadows the entire new folder and the conversion silently changes nothing (measured in #148/#149). `mv foo.js foo/index.js` then split.
  - Do not artificially reduce line count by e.g. putting multiple declarations on one line.
  - Do reduce line count by refactoring into multiple files without sacrificing readability.

ALWAYS use dependency injection for non-deterministic dependencies. Example:

```javascript
// BAD
const Widget = (x, y) => ({
  x,
  y,
  timestamp: Date.now(),
})

// GOOD
const Widget = (now) => (x, y) => ({
  x,
  y,
  timestamp: now(),
})

// inject runtime dependencies in index.js:
const { Widget } = require('./widget')
module.exports = {
  Widget: Widget(Date.now),
}

// mock dependencies in widget.test.js
const { Widget } = require('./widget')
const mockWidget = Widget(() => 1)(42, 42)
assert(mockWidget.timestamp === 1)
```

## Memories
