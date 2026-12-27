# `@sullux/tui` v1.2.0 Specification: Unified Pointer, Drag-and-Drop, Panel-Aware Selection & Interactive Borders

## Design Philosophy & Scope

`@sullux/tui` remains **strictly unopinionated about keybindings, toasts, and application semantics**. It provides:
1. A **unified pointer/cursor engine** that accepts input identically from hardware SGR mouse events *and* programmatic `ctx` calls (so any host app can implement keyboard selection or keyboard drag-and-drop with whatever keys it chooses).
2. **Bubble-able drag-and-drop & multi-click events** (`onDoubleClick`, `onTripleClick`, `onDragStart`, `onDragMove`, `onDragOver`, `onDrop`, `onDragEnd`).
3. **Panel-aware text selection & copy** as the built-in default behavior when a drag/multi-click is not `preventDefault()`'d by an app handler—emitting an unopinionated `onCopy` callback/event rather than rendering any library-owned toast.
4. **Source-range provenance** (`hardBreak`, `sourceText`, `sourceRange`, `mdWrap`) so copied flow text unwraps soft-wrapped lines cleanly and `rich` controls can copy back to original Markdown.
5. **Interactive border hit metadata & transparent border slots** so borders and corner handles (e.g. Excel-style `+` drag handles or border double-click panel copy) are first-class declarative controls.

---

## 1. Pointer & Drag Lifecycle (Unified Mouse + Programmatic API)

### 1.1 SGR Mouse Drag Tracking
- When `options.mouse !== false` and `options.selectable !== false` (or `options.mouseDrag !== false` when selection/DnD is active), `Tui` enables SGR button-motion reporting: `\x1b[?1000h\x1b[?1002h\x1b[?1006h` (and disables `\x1b[?1002l\x1b[?1006l\x1b[?1000l` on `restoreTerminal`).
- `Shift + drag` continues to be bypassed natively by the terminal emulator when desired.
- Click vs. drag disambiguation on `left` button:
  - `pointerDown` records `{ startX, startY, button, shift, alt, ctrl, downTime, target, path }`.
  - If `pointerMove` changes `(x, y)` from `(startX, startY)` (or a node opts into immediate drag), the interaction enters an active drag state (`dragging = true`), suppressing `onClick` on `pointerUp`.
  - If `pointerUp` happens on `(startX, startY)` without entering drag, existing focus + `onClick` behavior runs as before, and any existing persistent selection is cleared.

### 1.2 Multi-Click Detection
- Track recent `left` `pointerDown` clicks (`{ x, y, time }` within `options.multiClickMs ?? 400` and Manhattan distance `<= 1`).
- `clickCount === 2`: dispatch **`onDoubleClick(ctx, ev)`** up `hit.path`. If not `ev.isDefaultPrevented`, fall back to built-in **word selection** (panel-bounded) and copy.
- `clickCount === 3`: dispatch **`onTripleClick(ctx, ev)`** up `hit.path`. If not `ev.isDefaultPrevented`, fall back to built-in **unwrapped logical line / paragraph selection** (panel-bounded) and copy.

### 1.3 Drag-and-Drop Events (`onDragStart`, `onDragMove`, `onDragOver`, `onDrop`, `onDragEnd`)
All drag events bubble up the hit node path (like `onClick`) and support `ev.stopPropagation()` and `ev.preventDefault()`:
- **`onDragStart(ctx, ev)`** (fired on the `pointerDown` target path when drag begins):
  - Payload: `{ kind: 'drag', type: 'dragstart', startX, startY, x, y, dx, dy, button, shift, alt, ctrl, borderPart, target, targetId, dragData, setDragData(data), preventDefault(), stopPropagation() }`.
  - **Crucial rule**: Calling `ev.preventDefault()` (or having `node.draggable === true` / custom drag handler claim the drag) **claims the drag for application DnD** and skips built-in text selection. If unclaimed, built-in text selection takes over.
- **`onDragMove(ctx, ev)`** (fired while dragging in custom DnD mode):
  - Includes current `(x, y)`, `(dx, dy)` from `startX/startY`, `modifiers`, `sourceNode`, `hoverNode`, `dragData`.
- **`onDragOver(ctx, ev)`** (fired on the node path currently under `(x, y)` during custom DnD).
- **`onDrop(ctx, ev)`** (fired on the drop target path under `(x, y)` on `pointerUp` during custom DnD).
- **`onDragEnd(ctx, ev)`** (always fired on the source node path on `pointerUp` / `cancelPointer()` during custom DnD, with `{ cancelled: boolean }`).

### 1.4 Unopinionated Programmatic API on `ctx` (for Keyboard Cursor, Highlight & DnD)
`@sullux/tui` defines **no keyboard shortcuts** for cursor movement or selection. Host applications invoke these primitives from their own `onKeyPreview` / `onKey` handlers:

- **`ctx.setVirtualCursor(opts)`** — `{ visible?: boolean, x?: number, y?: number, style?: object, clampToFocus?: boolean }`
  - `visible: true` renders a non-destructive virtual cursor highlight on `grid[y][x]` during the post-paint overlay pass (e.g. invert or custom `fg`/`bg` without mutating any control).
  - If `x`/`y` are omitted when first shown, initializes inside the currently focused node's interior box (or `(0, 0)`).
- **`ctx.moveVirtualCursor(dx, dy, opts?)`** — moves virtual cursor by `(dx, dy)` clamped to screen (or to `opts.bounds` / current selection boundary when active). If a drag/selection is currently active, automatically invokes `ctx.pointerMove(...)`!
- **`ctx.getVirtualCursor()`** — returns `{ visible, x, y }`.
- **`ctx.pointerDown({ x, y, button = 'left', shift = false, alt = false, ctrl = false })`** — runs the exact same hit-test, `onDragStart` / selection-anchor pipeline as a hardware `mousedown`! (Allows e.g. `Alt+Space` or `Shift+Space` in the host app to latch modifiers for the entire drag.)
- **`ctx.pointerMove({ x, y, shift, alt, ctrl })`** — updates active drag or selection endpoint; triggers redraw.
- **`ctx.pointerUp({ x, y, button = 'left', shift, alt, ctrl })`** — finishes DnD (`onDrop` / `onDragEnd`) or finalizes text selection (copies to clipboard and emits `onCopy`).
- **`ctx.cancelPointer()`** — aborts active drag/selection (`onDragEnd({ cancelled: true })` or clears in-progress selection without copying).
- **`ctx.setSelectionMode(mode)`** — `'flow' | 'rect'` (can be called before or mid-drag so apps can bind e.g. `m` to toggle flow vs. rectangle selection even when the OS intercepts `Alt`).
- **`ctx.getSelectionMode()`** — returns `'flow' | 'rect'`.
- **`ctx.selectNode(nodeOrId, opts?)`** — programmatically selects the interior content of a panel/control (e.g., for border double-click panel copy!) and optionally copies (`opts.copy !== false`).
- **`ctx.copySelection()`** — copies the current selection to clipboard and emits `onCopy`.
- **`ctx.clearSelection()`** — clears the visible selection highlight and redraws.
- **`ctx.getSelection()`** — returns `{ active, mode, boundaryRect, start, end, text, markdown } | null`.

---

## 2. Panel-Aware Selection, Modes & Auto-Scroll

### 2.1 Panel Boundary Resolution
When selection starts at `(startX, startY)` on `hit.path`:
- Walk `hit.path` from leaf upward to find the **selection boundary node**:
  1. First ancestor with `node.selectionBoundary === true`, OR
  2. First ancestor with `node.type === 'border'` or `node.type === 'scroll'`, OR
  3. Root node if none exists.
  *(Nodes with `node.selectionBoundary === false` are skipped.)*
- Compute `boundaryRect`:
  - If the boundary node is a `border`, use its **interior box** (`{ x: box.x + 1, y: box.y + 1, width: box.width - 2, height: box.height - 2 }`, intersected with any active `clip`) so border glyphs are never included in selection!
  - Otherwise use `box` intersected with `clip`.
- All drag endpoints `(x, y)` and rendered highlight cells are strictly clamped to `boundaryRect`.

### 2.2 Flow vs. Rectangle Modes
- **Flow mode** (default):
  - Ordered by `(row, col)` relative to `boundaryRect`:
    - First row: `startX .. boundaryRect.right`
    - Middle rows: `boundaryRect.left .. boundaryRect.right`
    - Last row: `boundaryRect.left .. endX`
  - Works seamlessly when `(endY, endX)` is dragged above/left of `(startY, startX)` (normalizes `(min, max)` endpoints).
- **Rectangle mode** (`alt === true` on `pointerDown`, OR `ctx.setSelectionMode('rect')`):
  - Highlights `[minX..maxX] × [minY..maxY]` strictly inside `boundaryRect`.
  - Extracts each row `[minX..maxX]` trimming trailing spaces, joined by `\n`.

### 2.3 Selection Persistence & Rendering
- After `pointerUp` completes a selection and copies to clipboard, **the selection remains visibly highlighted** on `grid[y][x]` until:
  - the next `pointerDown` (click/drag elsewhere), OR
  - the next keyboard event (unless suppressed by host / or host calls `ctx.clearSelection()`, configurable via `options.clearSelectionOnKey !== false`), OR
  - `ctx.clearSelection()`.
- Highlight rendering happens as a lightweight **post-paint grid overlay** in `tui.js` right before `screen.draw(grid)` (default: invert `\x1b[7m` or `options.selectionStyle`, e.g. `{ bg: '#3b4261' }`), leaving `control.onRender` and layout caches untouched.

### 2.4 Scroll Container Auto-Scroll on Drag (Opt-Out)
- If an ancestor `scroll` node exists along the boundary path and `scrollNode.autoScrollOnDrag !== false` (enabled by default):
  - When `pointerMove` reaches within `1` row of the top or bottom edge of the `scroll` viewport (or `y < viewport.y` / `y >= viewport.y + viewport.height`), step `scroll` offset up/down by `1`–`3` lines (via the same mechanism as wheel scrolling, respecting `scroll === Infinity` unpinning).
  - Track selection endpoints in **scroll-content coordinates** (`contentY = screenY - viewport.y + effectiveScroll`) when inside a `scroll` container so scrolling while dragging keeps the anchor anchored to the original text line rather than the screen row, and copy extracts from the full scrolled content if scrolled off-screen!
  - Setting `autoScrollOnDrag: false` on a `scroll` node disables auto-scroll for that container.

---

## 3. Source-Range Provenance, Unwrapped Copy & Rich Markdown Copy

### 3.1 Per-Frame Segment Map (No `grid[y][x]` Bloat)
Do **not** attach provenance objects onto `grid[y][x]` cells (since `ScreenRenderer` runs `JSON.parse(JSON.stringify(newFrame))`). Instead, pass/attach a lightweight per-frame `renderMap` (array of visual line-span segments, indexed by `y` row):

```js
{
  node,
  y,
  xStart,                // inclusive screen column
  xEnd,                  // exclusive screen column
  text,                  // sanitized rendered text for this segment
  hardBreak,             // boolean: true if this visual row ends with a real '\n' in source
  sourceRange: [s1, s2], // optional [start, end) into node.sourceText
  mdWrap: [pre, post],   // optional e.g. ['**', '**'], ['*', '*'], ['`', '`']
}
```

### 3.2 Control Support (`text` & `rich`)
- **`text` control**:
  - Tracks which visual rows resulted from soft-wrapping (`hardBreak: false`) vs explicit `\n` (`hardBreak: true`).
  - Records one segment per rendered row (within `clip`).
- **`rich` control**:
  - Accepts optional `sourceText` (raw Markdown/source string) on the `rich` node and optional `sourceRange: [start, end]` and/or `mdWrap: [prefix, suffix]` on child spans.
  - `prepareFlowChildren` splits `sourceRange` proportionally/by character offset alongside `breakAfterChar` when a span wraps across lines, preserving `hardBreak: false` for soft-wraps and `hardBreak: true` for explicit line breaks / `pushEmptyLine`.
  - When `sourceText` is NOT provided, `rich` still populates `hardBreak` and derives `mdWrap` optionally from span styles (`bold` -> `['**', '**']`, `italic` -> `['*', '*']`) when `copyMarkdown !== false`.

### 3.3 Copy Extraction Algorithm
- **Flow selection**:
  - Intersect selected `(y, xStart..xEnd)` intervals with `renderMap[y]` segments inside `boundaryRect`.
  - For segments belonging to the same `node`:
    - If `node.sourceText` + `sourceRange` exist:
      - If selection covers the full span (`selStart === seg.xStart && selEnd === seg.xEnd`), use full `sourceRange` (which includes e.g. `**...**`).
      - If selection covers a partial slice of a span, slice inner text and balance `mdWrap` cleanly (or fall back to `seg.text.slice(...)` wrapped if appropriate) so broken `**T` markers are never emitted.
    - Otherwise concatenate `seg.text.slice(...)` across segments, emitting `\n` **only** at `hardBreak === true` boundaries (never inserting artificial newlines on soft-wraps!).
  - Across distinct block nodes (e.g. consecutive `text`/`rich` rows in a vertical layout), join with `\n` (trimming trailing whitespace per logical line).
  - Fallback for any cells not covered by `renderMap` (e.g. `canvas` or custom `onRender` controls): read `grid[y][x].char` trimmed per row.
- **Rectangle selection (`mode === 'rect'`)**:
  - Always reads literal `grid[y][x].char` within `[minX..maxX] × [minY..maxY]`, trimming trailing spaces per row, joined by `\n`.

---

## 4. Clipboard Output & Unopinionated `onCopy` Event

### 4.1 Clipboard Write
- Emit **OSC 52** to `stdout`: `\x1b]52;c;<base64(utf8Text)>\x07` (configurable via `options.osc52 !== false`).
- Optional local OS fallback when `options.clipboardFallback !== false`: if an available binary exists (`pbcopy` on macOS, `wl-copy` / `xclip -selection clipboard` / `xsel --clipboard --input` on Linux), pipe text asynchronously (`spawn` detached or non-blocking) when configured or when `process.env.SSH_TTY` is unset—never blocking the UI loop.
- Allow `options.copyToClipboard = (text, meta) => ...` override for tests and custom environments.

### 4.2 `onCopy` Notification Hook
- `@sullux/tui` **must not** render any toast/banner itself.
- Instead, emit **`options.onCopy?.(ctx, payload)`** (and/or root node `onCopy(ctx, payload)`) whenever a selection is copied:
  ```js
  {
    text,        // copied string (unwrapped / markdown-aware)
    chars,       // text.length
    lines,       // logical line count
    mode,        // 'flow' | 'rect' | 'node'
    rect,        // { x, y, width, height }
    source,      // 'mouse' | 'keyboard' | 'programmatic'
  }
  ```

---

## 5. Interactive Borders & Transparent Corner Handles (`border.js`)

### 5.1 Hit-Part Metadata (`ev.borderPart`)
When `hitTest` lands on a `border` node (`node.type === 'border'`), compute and attach to all mouse/click/drag events:
- `ev.borderPart`:
  - `'tl'` (`x === box.x && y === box.y`)
  - `'tr'` (`x === rightX && y === box.y`)
  - `'bl'` (`x === box.x && y === bottomY`)
  - `'br'` (`x === rightX && y === bottomY`)
  - `'top'` (`y === box.y && x > box.x && x < rightX`)
  - `'bottom'` (`y === bottomY && x > box.x && x < rightX`)
  - `'left'` (`x === box.x && y > box.y && y < bottomY`)
  - `'right'` (`x === rightX && y > box.y && y < bottomY`)
- `ev.borderOffset`: character offset along that edge (for `'top'`/`'bottom'`/`'left'`/`'right'`).

*(This makes double-clicking a panel border to call `ctx.selectNode(ev.target)`, dragging a `'right'`/`'bottom'` edge to resize a split pane, or dragging `'br'`/`'tl'` like a spreadsheet fill-handle trivial in app code.)*

### 5.2 Transparent Border Slots & Per-Part Styles
In `lib/controls/border.js`:
- Treat explicit `''` or `null` on any border slot (`tl`, `tr`, `bl`, `br`, `tc`, `bc`, `lc`, `rc`) as **"leave cell untouched / transparent"** (only fall back to `DEFAULTS.*` when the prop is `undefined`).
- Support optional per-part style overrides (`tlStyle`, `trStyle`, `blStyle`, `brStyle`, `tcStyle`, `bcStyle`, `lcStyle`, `rcStyle`, e.g. `{ fg: '#7aa2f7', bold: true }`) compiled via `compileAnsiStyle`.
- Example: a completely transparent 1-cell border with an interactive `+` handle at top-left:
  ```js
  {
    type: 'border',
    tl: '+',
    tlStyle: { fg: '#7aa2f7', bold: true },
    tr: '', bl: '', br: '', tc: '', bc: '', lc: '', rc: '',
    onDoubleClick: (ctx, ev) => {
      if (ev.borderPart === 'tl') { /* ... */ }
    },
    onDragStart: (ctx, ev) => {
      if (ev.borderPart === 'tl') { ev.preventDefault(); /* start drag */ }
    },
    inner: [/* ... */],
  }
  ```

---

## 6. Test Plan for `@sullux/tui`

1. **Mouse click vs. drag**: `mousedown` + `mouseup` on same cell fires `onClick` and clears prior selection; `mousedown` + `mousemove` + `mouseup` enters selection, suppresses `onClick`, keeps selection highlighted, writes OSC 52, and fires `onCopy` (`source: 'mouse'`).
2. **Panel clamping**: Dragging outside a `border` or `scroll` interior clamps strictly to `boundaryRect`; adjacent pane cells are never selected or copied.
3. **Double/Triple click**: `clicks === 2` selects word; `clicks === 3` selects full unwrapped logical paragraph across soft-wrapped rows.
4. **Rectangle selection**: `alt: true` on `pointerDown` (and `ctx.setSelectionMode('rect')`) selects `[minX..maxX] × [minY..maxY]` and trims trailing spaces per row.
5. **Rich/Text provenance**: Soft-wrapped `text` and `rich` copy with **no** artificial `\n`s; `sourceText` + `sourceRange` returns exact Markdown; partial span selection never emits broken `**T` markers.
6. **Scroll auto-scroll**: Dragging past viewport edge scrolls `scroll` container and anchors `contentY`; `autoScrollOnDrag: false` disables it.
7. **Unified Programmatic Pointer / DnD**: `ctx.setVirtualCursor`, `ctx.moveVirtualCursor`, `ctx.pointerDown` / `pointerMove` / `pointerUp` drive both custom `onDragStart` -> `onDragOver` -> `onDrop` -> `onDragEnd` (when `preventDefault()`'d) and fallback text selection + `onCopy` (`source: 'keyboard'`) with zero hardcoded keybindings in `@sullux/tui`.
8. **Interactive Borders**: `ev.borderPart` reports `'tl'`, `'top'`, `'br'`, etc.; `''`/`null` border slots leave underlying cells untouched; `ctx.selectNode(borderNode)` copies interior text.
