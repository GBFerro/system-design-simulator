# Redesign phase 2: trace card, lesson card, isometric ghost, instance and text nodes

**Status:** Approved
**Owner:** user (decision) · agent (draft)
**Date:** 2026-11-28

## Problem

Phase 1 ([2026-11-24-redesign-papel-quente.md](2026-11-24-redesign-papel-quente.md)) gave the app
the Papel quente identity, but it left three things out on purpose. First, the canvas nodes that
are not components still look like the old dashboard: the advisor's ghost is a violet card with a
lucide icon, an expanded node's instance cards are zinc boxes, and a text note is a transparent
rectangle. They took the tokens and nothing else. Second, the only way to see one request's path
is the Flow tab's sequence diagram, inside the right panel, away from the canvas. The mockup's
bottom-left trace card puts that path next to the design. Third, the teaching content (concept
library, hints, trade-off cards) is a set of loose lists. Nothing walks an interview candidate
through a design step by step and shows, with measured numbers, what each decision bought and what
it cost. Phase 2 builds the mockup's trace card (`Screen3D`), its lesson card (`Aprendizado`,
`Screen3D`) and the isometric ghost, instance and note nodes.

## Outcome

The advisor's ghost is a translucent isometric model of the component it would add. An instance
card shows a small model with its status halo next to its numbers. A note is a slip of warm paper
with a folded corner. A "Show trace" button next to the minimap toggle opens a small card above
the zoom controls. It lists, hop by hop, one sampled request of the last run or Analyze: who
called whom, read or write, cache hit or miss, OK or error, and how far into the request each hop
happened. Changing the request number shows another sample. A new Lesson tab in the right panel
teaches the URL Shortener in five steps (problem, two techniques, a failure, a summary). Each step
has a short story, a key idea, a "what changed" list whose numbers come from the simulation, a
button that shows the step's component on the canvas, and an "In the interview, say" checklist.
Every other problem gets a fallback card built from the content that already exists: the selected
component's concept and the problem's hints. All of it is presentation. The engine, the graph, the
undo history and the persisted data behave as they do today.

## Decisions

The user decided these on 2026-11-28. This spec records them and does not reopen them:

1. Phase 2 covers the trace card, the lesson card, and the isometric ghost, instance and text
   nodes. Everything else phase 1 left out stays out: auto-connect, the first-packet beat, and
   structural changes below 768 px.
2. **Lesson card: a 5-step lesson format and ONE pilot lesson.** The steps follow the mockup's
   anatomy: a short narrative, then a key idea, then "what changed" (a metric diff), then the
   camera on the node, then an "In the interview, say" checklist. The step kinds are Problem,
   Technique, Technique, Failure and Summary. The card has Back and Next buttons and shows
   "Step n of 5" with a step track. The simulation measures the "what changed" numbers; they are
   never hard-coded text. Only the pilot problem has a lesson. For every other problem the card
   falls back to the selected component's existing concept (`conceptLibrary.ts`: `whenToUse`,
   `keyTradeoffs`, and `interviewTips` as the "say in the interview" list) and the problem's
   hints. Every figure must be correct, and every component id must exist in `components.ts`.
   The copy is English.
3. **Trace card:** a toggle next to the minimap toggle opens a card above the zoom controls
   (bottom-left), closed by default. Its header reads "Traced request" and holds the total ms and
   a ‹ n/N › control. It shows one row per hop: numbered circle, route, method/result and ms.
   Cache hits are highlighted; request rows use the req color and response rows the resp color.
   The data comes from the existing on-demand trace, with **no engine change**. Without a run or
   Analyze the card shows an empty state. The card covers neither the zoom controls, the minimap,
   the dock nor the chaos timeline, and it carries `data-stage-card`. It shows on desktop and
   tablet and is hidden below 768 px.
4. **Instance cards:** a mini isometric model with the metrics. The 176×68 card and
   `INSTANCE_CARD_STEP = 84` stay as they are. The card gains the component's `IsoModel` at about
   48 px, with its status halo, on the left. Everything the card shows and does today stays.
5. **Text notes:** a paper slip. Warm-paper background, light shadow, folded corner and IBM Plex
   Mono ink, all through tokens. Behaviour is unchanged. Also a fix: on a read-only tab the editor
   must not open.
6. **Advisor ghost** (agent proposal; the user approves it by approving this spec): the ghost
   renders its archetype's `IsoModel` in the 160×120 node layout, translucent, with a dashed
   accent outline and the existing "New" pill. `data-ghost-node`, the non-interactive flags and the
   ghost edges stay unchanged.
7. The user approves isometric drawings that have no mockup from screenshots in the slice's PR,
   as in phase 1 decision 7.

Decisions 8 to 16 answer the draft's open questions. The user decided them on 2026-11-28:

8. **The pilot's Failure step is a cache flush (stampede):** the catalog's `cache-flush` on the
   step-3 graph's `cache` node (draft option b). Approach, step 4, has the fault spec, the claims
   and the figures worked out from the code.
9. **A step relates to the graph by measurement only:** each step's graph is measured off the
   canvas, and a "Show on canvas" button frames the focus component when the canvas has it (the
   draft, unchanged). No "Open this step" tab and no automatic camera move on Back or Next.
10. **The Lesson tab comes first, as in the mockup, and is hidden in interviews.** In free mode
    Lesson is the first tab of Design, Simulate and Failures, so it is the tab each of those steps
    opens on. `interviewTools` filters it out.
11. **Trace card:** N = 10 (‹ 1/10 ›), read requests only. No read/write switch.
12. **Result labels:** READ, WRITE, ASYNC, OK, ERROR, HIT and MISS. No `GET` and no `301`.
13. **Short viewports:** the card's height at 1024×768 is measured on the slice-2 branch (slice 2
    note). If it is too small, the orchestrator asks the user again before moving the card.
14. **Read-only notes also hide their resize handles** (criterion 8 stands), under the
    "read-only tabs hide edit affordances" rule.
15. **Note tokens:** the hex values of criterion 6 are the proposal. The user approves them, or
    names others, from the slice-1 screenshots.
16. **Summary step:** the mockup's "where the time went" bar stays out of the pilot.

Decided by the user on 2026-12-03, from what building slice 3 showed:

17. **Summary structure:** the Summary step's structural lines compare with step 1, the same
    baseline as its metrics (criterion 23).
18. **Two more tests change on purpose**, listed under "Existing tests this spec changes on
    purpose".

## Acceptance criteria

Criteria are grouped by slice. "Light" means `<html>` without `.dark`; "dark" means `<html
class="dark">`. Token values are exact hex, compared case-insensitively after `getComputedStyle`.
"A snapshot" is a runtime snapshot from Analyze, a live run, or one pushed through
`window.__runtimeStore`.

**Slice 1: isometric ghost, instance cards and paper notes (tracer)**

1. While an advisor fix is previewed (the `advisor.spec.ts:8` design, "Preview" on the read-cache
   finding), `[data-ghost-node="cache"]` contains exactly one `svg[data-iso-kind]`. Its value is
   `isoArchetypeOf("cache")` and its `data-iso-tint` is `isoTintOf("cache")`. The ghost's
   `.react-flow__node` box measures 160 × 120 px (±1). The model's wrapper has a computed opacity
   of at least 0.4 and below 1. A `[data-ghost-outline]` element has `border-style: dashed` and a
   border color equal to `--sf-accent`, in both themes. The "New" pill is still there. The ghost
   has no `[data-iso-status]` and no `[data-iso-selected]`.
2. The ghost stays outside the design. Clicking it selects nothing, its handles cannot start a
   connection, and Escape removes every `[data-ghost-node]` and `[data-ghost-edge]`. The ghost
   edges are unchanged: `advisor.spec.ts` passes without any edit.
3. On an expanded node (its ×N button), every `[data-testid=instance-card]` contains exactly one
   `svg[data-iso-kind]` whose value is `isoArchetypeOf` of the node's component, with a rendered
   width between 44 and 52 px, to the left of the card's name. Every card measures 176 × 68 px
   (±1), with or without a snapshot. Two cards next to each other are 84 flow units apart
   (`INSTANCE_CARD_STEP`).
4. With a snapshot whose node status is `ok`, `warn` or `critical`, each live card's model shows a
   halo whose `data-iso-status` is `ok`, `slow` or `err`. A card whose instance a fault took down
   (`data-down="true"`) shows `err`. With no snapshot, no card shows a halo. The status icon with
   its `aria-label` "Status: …" is still in the card, so status is still color AND icon.
5. An instance card still shows, as today, "{label} #n" (or "+N instances" on the stacked card),
   its req/s share, p99 ("—" when down), the utilization bar and its percentage, and the "down" /
   "k down" badge. The lane-0 ×N button is still named "Hide the N instances" and collapses the
   node. `tests/unit/instance-graph.test.ts`, `tests/unit/instances.test.ts`,
   `metrics.spec.ts:309` and `stage.spec.ts:632` pass without any edit.
6. The root defines `--sf-note-bg` (light `#FBF1DA`, dark `#3A3226`), `--sf-note-fold` (light
   `#EADBB8`, dark `#2A241B`) and `--sf-note-shadow`. Unselected, a text node's card has a
   computed background of `--sf-note-bg` and a non-`none` `box-shadow` equal to
   `--sf-note-shadow`. An `aria-hidden` `[data-note-fold]` element sits in its top-right corner,
   with a background of `--sf-note-fold`. Its text (the `pre`, and the `textarea` while editing)
   computes a `font-family` that contains `IBM Plex Mono` and a color equal to `--sf-ink`; the
   placeholder computes to `--sf-muted`. Ink and muted on `--sf-note-bg` reach at least 4.5:1 by
   the WCAG 2.x formula in both themes (light 14.2 and 5.3; dark 10.5 and 4.8).
7. Notes behave as today. A double-click (a tap on a selected note with a coarse pointer) opens
   the editor. Typing and then blurring commits one change. Escape reverts it. The resizer keeps
   its 140 × 48 minimum. A note made with "Add Note" measures 272 × 48 (`TEXT_NODE_SIZE`). The
   existing note tests (`redesign.spec.ts:1157` among them) pass.
8. On a read-only tab, a double-click on a note, a tap on a selected note, or a `textnode:edit`
   event for its id opens no `textarea`, and the note's resize handles are not rendered. The
   note's text is unchanged afterwards.
9. With `prefers-reduced-motion: reduce`, the ghost, the instance-card models and the notes add no
   running animation. Every element they add computes `animation-name: none`, except the
   `.iso-motion` parts, which `globals.css` already turns off.

**Slice 2: trace card**

10. From 768 px up, on a canvas step, a `[data-testid=trace-toggle]` button sits in the
    bottom-left group, right after `[data-testid=minimap-toggle]`. Its text is "Show trace", or
    "Hide trace" while the card is open, and it carries `aria-expanded` and `aria-controls`. On a
    fresh load `[data-testid=trace-card]` is not rendered. The toggle opens the card, the next
    click removes it, and after a reload the card is closed again: the persisted `appStore` value
    in `localStorage` holds no trace field. Below 768 px neither the toggle nor the card is
    rendered.
11. The open card is a `role="region"` named "Traced request" with `data-stage-card`, a 14 px
    border radius and a 1.5 px border. Its header text starts with "Traced request". It contains
    no `<canvas>` and no SVG diagram, only rows.
12. At 1440×900, 1280×800 and 1024×768, the open card's box intersects none of
    `.react-flow__controls`, `.react-flow__minimap`, `[data-testid=chaos-timeline]`,
    `[data-testid=stage-dock]`, `[data-testid=stage-rail]`, `[data-testid=stage-panel]` and
    `[data-testid=stage-topbar]`. This holds in all four combinations of minimap shown or hidden
    and chaos timeline shown (a fault injected in a live run) or not. Its left edge lines up with
    the zoom controls' left edge (±1 px). When the rows do not fit, the card's row list scrolls
    (`overflow-y: auto`) and the card does not grow past what is free.
13. The open card counts as a floating card. Ten tap-adds never place a node under it. A palette
    or dock drag released over it adds nothing. After Fit View, no node box intersects it.
14. Without a snapshot the card shows `[data-testid=trace-empty]` with "Run the simulation or
    Analyze to see a traced request", shows no rows, and requests no trace (its `data-traces`
    stays `0`). With a snapshot on a design with no entry, it shows "No entry point: connect a
    Client or an entry node" (`NO_ENTRY_WARNING`).
15. After Analyze on a client → app server → cache (reads) + database (writes, reads after a miss)
    design, `[data-testid=trace-total]` has a `data-total-ms` equal to the Flow tab's
    `[data-testid=flow-total]` `data-total-ms` for read request #1. Its text is formatted like the
    Flow tab's: one decimal under 10 ms, whole ms above.
16. The card has one `[data-trace-row]` per arrow of `sequenceLayout` for that request, in the
    same order. For each row, `data-kind` (`call`, `response`, `async`), `data-n`, `data-at` and
    the route text "{from label} → {to label}" are equal to the Flow tab's `[data-arrow]`,
    `data-n`, `data-at`, `data-from-label` and `data-to-label` for read request #1. The row's
    time column shows `data-at` (ms since the request started, cumulative) in the same format. A
    call row's `title` holds its round trip (`ms`), as the Flow tab shows it.
17. A row's result label is `HIT` or `MISS` on a call into a cache with a hit or miss mark, `READ`
    or `WRITE` (the traced class) on any other call, with ", retry k" when `attempt` is k > 0,
    `ASYNC` on an async call, and `OK` or `ERROR` on a response. A call row with a cache hit has
    `data-hit="true"` and a background of `--sf-accent-soft`; no other row has that background.
    The numbered circle is `--sf-req` on call and async rows and `--sf-resp` on response rows. An
    `ERROR` label is `--sf-err`. These hold in both themes.
18. The header's ‹ n/N › control reads "1/10" when the card opens. › moves to 2/10 and requests
    exactly one trace (`data-traces` + 1). ‹ is disabled at 1/10 and › at 10/10. Going back to
    1/10 shows the same rows and total as before, because the same design, seed and index give the
    same trace.
19. During a live run, the card requests no trace from ticks: `data-traces` stays the same over
    3 s of running. Injecting a fault requests exactly one new trace, as the Flow tab does.
20. On a read-only reference tab, after Analyze, the card shows the reference's rows. The Flow
    tab's behaviour and its e2e specs are unchanged.

**Slice 3: lesson card**

21. In free mode the right panel's tab lists are: Design: Lesson, Props, Flow; Simulate: Lesson,
    Simulate, Flow, Props; Failures: Lesson, Chaos, SLO, Props; Evaluate unchanged (decision 10).
    Moving to Design, Simulate or Failures (Next, Back, the step bar or the rail) opens Lesson,
    because a step change opens the step's first tool (`withStep`, `appStore.ts:73-78`). A page
    load keeps today's opening tab: `activeRightTab` is unpersisted and starts at `properties`,
    which those three steps still hold (see Open questions). In interview phase 5 the tabs stay
    Props, Flow, Simulate (no Lesson): `interviewTools(4)` still returns
    `["properties", "flow", "simulation"]`. `stepForTab` returns what it returns today for every
    existing tab. The tests under "Existing tests this spec changes on purpose" are updated to
    exactly these lists and openings, and their other assertions are unchanged.
22. With the URL Shortener selected, the Lesson tab shows `[data-testid=lesson-card]` with "Step 1
    of 5". It holds an `ol` named "Lesson steps" with 5 items whose kinds read Problem, Technique,
    Technique, Failure and Summary, in that order; the current item has `aria-current="step"`. It
    shows the step's title and narrative, a `[data-lesson-key-idea]` box, a "What changed" list,
    an "In the interview, say" list of checkboxes, and a "Common mistake" box
    (`[data-lesson-mistake]`) on the steps that have one. Back is disabled on step 1. Next is named
    "Next: {next step's title}" and is disabled on step 5. Back and Next move one step.
23. Each "What changed" metric line `[data-lesson-change]` carries `data-metric` (`p99`,
    `errorRate`, `throughput`, `focusRps`, `costMonthly`), `data-before` and `data-after`. Its text
    shows both values with the existing formatters (ms, %, req/s, the app's currency), and the p99
    line also shows the problem's SLO target. The values are exactly what `measureLessonStep`
    returns for that step. On steps 2 and 3, `data-before` equals the previous step's `data-after`
    for the same metric. On step 4 (Failure), before is step 3's healthy state and after is the
    same graph under the step's fault. On step 5 (Summary), before is step 1 and after is step 3.
    Step 1 shows its values with no before. Structural lines (`[data-lesson-change="added"]`,
    `"removed"`, `"instances"`) name the components the step's graph adds or removes and the
    instance counts it changes, compared with the previous step, except on step 5 (Summary), where
    they compare with step 1 as the metrics do (decision 17). While measuring, the list shows
    "Measuring…".
24. `measureLessonStep(lesson, i)` (pure, in-thread `analyze()` at the problem's peak, reads +
    writes, with its read ratio, as `scoring/measure.ts` does) returns bit-identical values when
    called twice. Every step's `claims` hold for the measured values. Claims are things like "this
    node is a bottleneck", "this node is not a bottleneck", "p99 within the SLO" or "the error rate
    went up". Step 4's fault is `cache-flush` on the `cache` node, with a `durationSec` short
    enough that the measured hit rate stays near 0 (decision 8). Its claims are that `nosql-db` is
    a bottleneck and that p99 is higher than step 3's; if the unit test refutes the bottleneck
    claim, it becomes "`nosql-db`'s offered load went up" (Approach, step 4). Step 3's graph is the URL Shortener's reference solution: same componentIds, params
    and edge rules as `buildReferenceGraph(url-shortener)`. A claim that a measurement contradicts
    fails the unit test, and the fix is the copy, never the engine, the reference or the
    `engine-golden` fixture.
25. `tests/unit/lessons.test.ts` checks the lesson's content. Every componentId in a step's graph,
    focus or fault target exists in `components.ts`. No step graph uses a componentId twice, and
    every step graph has an entry node. The 5 step kinds come in the order above. Each step has a
    non-empty title, narrative and key idea, and 1 to 4 "say" items. No static string of the
    lesson contains a digit other than in `p50`, `p95` or `p99`: every figure on screen is
    measured.
26. Changing lesson step only changes what is visible. Going Next through all 5 steps and Back to
    step 1 leaves the undo count, the node and edge counts, the persisted canvas in
    `localStorage`, the chaos store's fault list, and a live run's playback and clock exactly as
    they were. The Failure step's fault is measured off the canvas and never injected into the run.
27. Each step names a focus component. "Show on canvas" (`[data-lesson-focus]`) is enabled when
    the active canvas has a node with that componentId. A click moves the viewport so that node's
    box lies in the area the floating cards leave, and leaves every node's `selected` flag and the
    undo count unchanged. Otherwise the button is disabled, with the hint "Not on this canvas".
    With reduced motion the move is instant (duration 0).
28. The lesson step and the checklist ticks are unpersisted. Ticking items and changing step
    change no `localStorage` key. A reload, or choosing another problem and coming back, shows step
    1 with nothing ticked.
29. For any other built-in problem (e.g. Twitter / News Feed), the Lesson tab shows
    `[data-testid=lesson-fallback]`. With a component node selected, it shows "When to use", "Key
    trade-offs" and "In the interview, say" lists equal to that component's `whenToUse`,
    `keyTradeoffs` and `interviewTips` in `conceptLibrary.ts`, then a "Hints" list with the
    problem's hint titles and contents. With nothing selected, it shows the hints and "Select a
    component to see what to say about it". A problem with no hints (a custom problem) shows "No
    hints for this problem yet". The lesson and the fallback work on read-only tabs.
30. With `prefers-reduced-motion: reduce`, changing step plays no transition: the card's elements
    compute `transition-duration: 0s` and `animation-name: none`.

**Every slice**

31. `bash scripts/verify.sh` passes on the slice's head and the whole e2e suite passes (the slices
    touch layout, canvas nodes and the panel's tabs). The engine diff
    (`git diff --stat src/engine tests/unit/fixtures`) is empty: no file under `src/engine/`
    changes, nor the `engine-golden` fixture. `package.json` gains no runtime dependency, and the bundle-size check passes without
    a baseline edit.
32. `docs/architecture.md` describes the new files (the architecture-map unit test passes). Slice
    1 updates its Canvas/UI paragraph for the ghost, instance and note looks and the read-only
    note. Slice 2 adds the trace card to the Flow tab paragraph (shared trace, never on a tick).
    Slice 3 adds the Lesson tab to the Guided layout paragraph and the lesson data rule (measured
    figures, claims tested) to Data conventions.

## Out of scope

- Any engine, scoring, cost, SLO, advisor or persistence-schema change, and no `STORE_VERSION`
  bump. The trace card reads the existing `traceCanvas`. The lesson reads the existing
  `analyzeGraph` and `analyzeGraphUnderFault` from `engine/client.ts` and the existing
  `estimateCost`.
- Auto-connect, the first-packet beat, and structural changes below 768 px (decision 1).
- HTTP methods and status codes in the trace (the mockup's `GET`, `301`). `RequestTrace` has none
  (`engine/types.ts:247-270`), and inventing them would teach something the model does not
  simulate.
- The fuller `Screen` trace variant: play, step and restart, and the detail column.
- Hovering a trace row to highlight its edge (the Flow tab keeps that), and a read/write switch on
  the card.
- Lessons for any problem other than the pilot. The `guide` field of LRN-03 in
  `docs/14-estudo.md`: this pilot is the first step toward it and does not add that field.
- The `Aprendizado` mockup's extra boards: "where the time went" (a breakdown bar), the in-place
  glossary tooltip, and the ← / → / Space / A shortcuts (← and → already nudge the selection on
  the canvas).
- Loading a lesson step's graph onto the canvas or into a tab, and moving the camera on Back or
  Next (decision 9).
- Persisting lesson progress or checklist ticks.
- New isometric archetypes: the ghost and the instance cards reuse the 15 archetypes of phase 1.

## Approach

**Isometric ghost, instance cards, notes (slice 1).** `GhostNode.tsx` draws the archetype's
`IsoModel` (`isoArchetypeOf(data.componentId)`, `isoTintOf`), at the same 96 px and in the same
160 × 120 box as `ComponentNode`. It passes no `status` and no `selected`. The wrapper is
translucent through opacity, and an absolutely positioned `[data-ghost-outline]` has a dashed
`--sf-accent` border. The "New" pill and the `×N` / "1 instance" line stay. `previewGraph.ts` and
its `GHOST` flags are untouched. `InstanceNode.tsx` keeps its fixed `h-[68px] w-[176px]` box. The
lucide icon becomes a 48 px `IsoModel` on the left, with `status` mapped by the same table
`ComponentNode` uses (`ok`, `slow`, `err`; down = `err`), and the text column takes the rest. The
card's status icon stays, so status is color and icon. The mapping table moves from
`ComponentNode.tsx` to `lib/iso.ts` so that both read one source. `TextNode.tsx` takes the paper
look from new tokens in `globals.css`: `--sf-note-bg`, `--sf-note-fold` and `--sf-note-shadow`
(light `1px 2px 0 #26211C2E`, dark `1px 2px 0 #00000080`). The folded corner is an `aria-hidden`
`span` (a CSS triangle), and the ink is `--sf-ink` with `font-mono`. The selected and editing
dashed outlines stay. It reads `useIsActiveTabReadOnly()` in render, and
`isActiveTabReadOnly(useCanvasStore.getState())` in the double-click, tap and `textnode:edit`
handlers: on a read-only tab they return early and `NodeResizer` is not rendered. The store guard
at `canvasStore.ts:885-888` stays. Measured while drafting: no UI path puts a note on a read-only
tab today. References hold no text nodes, and add, paste and the top bar's Add Note are blocked
there. So the e2e for criterion 8 seeds the persisted canvas in `localStorage` with a read-only
tab that holds a note.

**Trace card (slice 2).** The trace logic of `FlowPanel.tsx` (`designKey`, `useTraceRps`,
`useActiveFaultsKey`, the `traceCanvas` effect and its `data-traces` counter) moves into a hook,
`components/panel/useRequestTrace.ts`. FlowPanel calls it and renders exactly as today. The new
`components/canvas/TraceCard.tsx` calls it with `cls: "read"`, its own index 0–9, and `enabled`
only while a snapshot exists (no snapshot, no trace: criterion 14). The trace has the same
recompute keys, so a tick never triggers a trace. The card lays the trace out with the existing
pure `sequenceLayout` and renders one row per arrow. Rows are numbered by `arrow.n` (a response
repeats its call's number, as in the Flow tab). The time column shows `arrow.at`, cumulative, which
matches the mockup's 0.0 / 2.3 / 4.5 / 6.2 ms ending at the total. The round trip goes in the
row's title. The cache mark of a call (`layout.marks` with the same `n`) turns its label into
HIT or MISS. A pure `lib/traceRows.ts` maps arrows and marks to rows and labels, so the unit tests
cover it. The card is a `StageCard` (`data-stage-card`), so `canvasOverlayRects`,
`framedViewport` and `PaletteDnd`'s drop check count it with no change. It sits in the canvas
layer at the zoom controls' left. Its bottom is 12 px above the highest of the zoom controls, the
minimap (when shown) and the chaos timeline (when shown), read from their boxes with a
`ResizeObserver`. Its top stops 12 px below the rail's bottom, and the row list scrolls inside. The
toggle's open state is an unpersisted `appStore` field next to `minimapVisible`, left out of
`partialize`. Both the toggle and the card are `hidden md:block`.

**Lesson (slice 3).** _How a step relates to the graph:_ each step carries its own graph state,
in the reference-solution shape (`{ nodes: [{ componentId, params }], edges }`), and the card
**measures those graphs off the canvas**. It never reads or writes the user's graph. This is the
simplest choice that keeps the numbers measured and deterministic: the same lesson always shows the
same numbers for a given engine, whatever the user drew, and nothing the lesson does can edit the
graph, push an undo entry or touch a run (AD-004 holds by construction). The data lives in
`src/data/lessons.ts`. It has one `Lesson` per problem id (the pilot only), with 5 `LessonStep`s:
`kind`, `title`, `narrative`, `keyIdea`, `say[]`, optional `mistake`, `focus` (a componentId),
`graph` (on the Problem and Technique steps), `fault` on the Failure step (a `FaultSpec` whose
target is a componentId), `metrics` (which metric lines to show) and `claims`. Steps 4 and 5 reuse
step 3's graph. The pure `lib/lesson.ts` builds each graph with `buildReferenceGraph({ ...problem,
referenceSolution: step.graph })`. It measures through an injected `analyze`/`analyzeUnderFault`
pair: the worker functions in the UI, the in-thread ones in unit tests. It measures at the
problem's peak with the problem's read ratio, as `scoring/measure.ts` does. It prices each step
with `estimateCost` at the measured node loads, and it diffs two measurements into lines: metrics
from the steady state, structure from the two graphs. The UI caches the 4 measurements (steps 1
to 3, plus the fault) for the open problem.

_Pilot:_ the URL Shortener (`problems.ts:6`). It exists. Its reference has a look-aside cache in
front of the database (`app-server → cache reads`, `app-server → nosql-db [writes, after_miss
cache]`) and `nosql-db ×2`. It is the default problem, and it is the mockup's example. The
arc, with every claim to be confirmed by the unit test:

1. Problem: DNS → one App Server → NoSQL. Claim: the app server is the bottleneck.
2. Technique: a load balancer and the reference's 45 app servers, with no cache. Claim: the app
   server is no longer the bottleneck and the NoSQL database is. Measured while drafting: 2 ×
   50,000 req/s of default capacity against a 101,000 req/s peak.
3. Technique: the reference itself, cache in front. Claim: p99 within the SLO, which `data.test.ts`
   already guarantees for every reference.
4. Failure: `cache-flush` ("Cache flush (stampede)", `catalog.ts:567-596`) on the step-3 graph's
   `cache` node (decision 8). It sets the cache's hit rate to 0 and lets it recover as
   h·(1 − e^(−t/τ)), with τ = 30 s by default, and the `after_miss` edge sends every miss to
   `nosql-db`. `analyzeUnderFault` reads a fault just before its end (`faults/steady.ts:33-35`).
   With no `durationSec` this fault ends by itself at 5τ = 150 s (`compile.ts:117-123`), when the
   hit rate is back to 99.3% of its 0.9 (`schemas/cache.ts:7`), so the measurement would barely
   move. The step's `FaultSpec` therefore sets `durationSec: 1`: the reading is the first second
   of the stampede, at a hit rate of about 0.03. Claims: `nosql-db` is the bottleneck, and p99 is
   higher than step 3's. Worked out from the code while drafting, not run (this session had no
   shell): healthy, `nosql-db` takes 1,000 writes plus 10% of 100,000 reads, about 11,000 of its
   2 × 50,000 req/s (utilization about 0.11). In the first second it takes about 1,000 + 97,000 =
   98,000 (about 0.98, above `UTILIZATION_CRITICAL` = 0.8, `analyze.ts:460`). The bottleneck claim
   holds while the measured hit rate stays under about 0.21, that is for a `durationSec` under
   about 8 s at τ = 30 s. There is no claim on the error rate or the SLO: at about 0.98 the
   database is still under its capacity, so whether requests fail or p99 leaves the SLO depends on
   queueing that only the unit test measures. If the unit test refutes the bottleneck claim, the
   claim becomes "`nosql-db`'s offered load went up", which follows from the miss share, and the
   copy says that instead. The cache's "Stampede protection" param is not modelled by the engine
   (nothing outside `schemas/cache.ts:49` reads it), so the copy may name request coalescing and
   TTL jitter as the fix (the problem's own hint) but shows no measured number for them.
5. Summary: step 1 against step 3, cost included.

_Where it lives:_ a new `RightTab` `"lesson"` ("Lesson"), first in the Design, Simulate and
Failures tool lists, as in the mockup, where Aula opens first (decision 10). `withStep` already
opens a step's first tool, so every step change into those three steps opens Lesson with no other
change. The unpersisted `activeRightTab` keeps its `properties` start, so a page load still opens
Props there. `interviewTools` filters `"lesson"` out, because the lesson would hand the candidate
the answer; after the filter it returns the same list as today. It uses
base-ui Tabs like the other tabs. `components/panel/LessonPanel.tsx` renders the lesson card or
the fallback. The fallback reuses `getConceptByComponentId` and `problem.hints`, and its
"say" list is `interviewTips`. Step index and ticks live in component state keyed by problem id
(nothing persisted). "Show on canvas" frames the active canvas's node with the focus componentId
through `lib/framing.ts`'s `framedViewportNow`, at duration 0 under reduced motion, with no
selection change and no store write.

## Files likely touched

- `src/components/canvas/nodes/GhostNode.tsx`: isometric ghost.
- `src/components/canvas/nodes/InstanceNode.tsx`: mini model with halo.
- `src/components/canvas/nodes/TextNode.tsx`: paper slip, read-only guard.
- `src/components/canvas/nodes/ComponentNode.tsx`, `src/lib/iso.ts`: the shared status mapping.
- `src/app/globals.css`: `--sf-note-*` tokens, the ghost outline.
- `src/components/panel/useRequestTrace.ts` (new), `src/components/panel/FlowPanel.tsx`: the
  shared trace hook.
- `src/lib/traceRows.ts` (new): arrows and marks to card rows.
- `src/components/canvas/TraceCard.tsx` (new), `src/components/canvas/DesignCanvas.tsx`: the card
  and its toggle.
- `src/store/appStore.ts`: unpersisted trace-card toggle.
- `src/data/lessons.ts` (new): the pilot lesson.
- `src/lib/lesson.ts` (new): step graphs, measuring, diff.
- `src/components/panel/LessonPanel.tsx` (new), `src/components/panel/RightPanel.tsx`: the Lesson
  tab.
- `src/lib/steps.ts`: `"lesson"` in `RightTab` and `TOOLS_BY_STEP`, filtered out of
  `interviewTools`.
- `docs/architecture.md`: map entries and the paragraphs of criterion 32.
- `tests/unit/theme-tokens.test.ts` (note contrast), `tests/unit/trace-rows.test.ts`,
  `tests/unit/lesson.test.ts`, `tests/unit/lessons.test.ts` (new), `tests/unit/steps.test.ts`,
  `tests/unit/wizard-store.test.ts`.
- `tests/e2e/redesign.spec.ts` or new `tests/e2e/redesign-2.spec.ts`; `tests/e2e/wizard.spec.ts`
  (`TABS_BY_STEP`).

## Test plan

| Criterion | Test that proves it                                                                       | Kind (unit, integration, e2e) |
| --------- | ----------------------------------------------------------------------------------------- | ----------------------------- |
| 1         | `redesign-2.spec.ts` iso ghost (both themes)                                              | e2e                           |
| 2         | `advisor.spec.ts` unchanged + `redesign-2.spec.ts` ghost not selectable                   | e2e                           |
| 3         | `redesign-2.spec.ts` instance card model and size                                         | e2e                           |
| 4         | `redesign-2.spec.ts` instance halo via `window.__runtimeStore`                            | e2e                           |
| 5         | `instance-graph.test.ts`, `instances.test.ts`, `metrics.spec.ts:309`, `stage.spec.ts:632` | unit + e2e                    |
| 6         | `theme-tokens.test.ts` note tokens + contrast; `redesign-2.spec.ts` paper note            | unit + e2e                    |
| 7         | existing note tests + `redesign-2.spec.ts` edit / Escape / resize                         | e2e                           |
| 8         | `redesign-2.spec.ts` read-only note (seeded persisted tab)                                | e2e                           |
| 9         | `redesign-2.spec.ts` reduced motion, slice 1                                              | e2e                           |
| 10        | `redesign-2.spec.ts` trace toggle, reload, below 768                                      | e2e                           |
| 11        | `redesign-2.spec.ts` trace card shape                                                     | e2e                           |
| 12        | `redesign-2.spec.ts` trace card geometry, 3 sizes × 4 combinations                        | e2e                           |
| 13        | `redesign-2.spec.ts` tap-add, drop and Fit View with the card open                        | e2e                           |
| 14        | `redesign-2.spec.ts` empty and no-entry states                                            | e2e                           |
| 15, 16    | `redesign-2.spec.ts` card vs Flow tab, same request                                       | e2e                           |
| 16, 17    | `trace-rows.test.ts` rows, labels, numbering, cumulative time                             | unit                          |
| 17        | `redesign-2.spec.ts` hit row and colors (both themes)                                     | e2e                           |
| 18        | `redesign-2.spec.ts` ‹ n/N › and determinism                                              | e2e                           |
| 19        | `redesign-2.spec.ts` no trace from ticks, one on inject                                   | e2e                           |
| 20        | `redesign-2.spec.ts` reference tab + existing Flow specs                                  | e2e                           |
| 21        | `steps.test.ts`, `wizard-store.test.ts`, `wizard.spec.ts`                                 | unit + e2e                    |
| 22        | `redesign-2.spec.ts` lesson card anatomy and navigation                                   | e2e                           |
| 23        | `lesson.test.ts` diff lines; `redesign-2.spec.ts` before/after chain                      | unit + e2e                    |
| 24        | `lesson.test.ts` determinism, claims, step 3 = reference                                  | unit                          |
| 25        | `lessons.test.ts` content rules                                                           | unit                          |
| 26        | `redesign-2.spec.ts` lesson steps change nothing (live run)                               | e2e                           |
| 27        | `redesign-2.spec.ts` Show on canvas, enabled and disabled                                 | e2e                           |
| 28        | `redesign-2.spec.ts` lesson state not persisted                                           | e2e                           |
| 29        | `redesign-2.spec.ts` fallback, selected / none / custom problem                           | e2e                           |
| 30        | `redesign-2.spec.ts` reduced motion, lesson                                               | e2e                           |
| 31        | `verify.sh` receipt, full e2e, engine diff empty                                          | check                         |
| 32        | `architecture-map.test.ts` + review                                                       | unit + review                 |

How the tests work. Halo and metric tests push synthetic snapshots through `window.__runtimeStore`.
Trace-card e2es press Analyze (`SimulationControls`), then read the Flow tab's `[data-arrow]`
attributes for the same request and compare them with the card's rows. Lesson unit tests run the
real `analyze()` in Node, through the same `lib/lesson.ts` the UI uses, and assert claims and
determinism, never hard-coded figures, so they stay valid when the engine changes. Reduced motion
uses `page.emulateMedia({ reducedMotion: "reduce" })`. Criterion 31's engine check is
`git diff --stat src/engine tests/unit/fixtures`.

Gaps, named:

- The look of the ghost, the instance-card model and the paper slip against the mockups has no
  automated test. The user approves it from the slice-1 screenshots (decision 7).
- That the lesson's prose is correct beyond its claims is checked by review. The claims cover every
  statement about direction and bottlenecks, but not, for example, the wording of a key idea.
- That the copy is English is checked by review.
- Unit tests run in Node only, so component markup is checked through e2e.

Existing tests this spec changes on purpose, all in slice 3. Measured while drafting by grepping
`tests/` for `TOOLS_BY_STEP`, `TABS_BY_STEP`, `activeRightTab`, `interviewTools` and every step
change (`goToStep`, Next, Back, the step bar and the rail) followed by panel content read without
a tab click. Four places in three files:

- `tests/unit/steps.test.ts:18-29`: `ALL_TABS` gains `"lesson"`, or the WIZ-10 reachability
  check at `:48` fails.
- `tests/unit/steps.test.ts:37-39`: Design, Simulate and Failures start with `"lesson"`. `:40`
  (Evaluate) and `:85-87` (`interviewTools`) stay as they are.
- `tests/unit/wizard-store.test.ts:30-32`: the opened tabs become
  `["lesson", "lesson", "lesson", "score"]`, and Back from Evaluate opens `"lesson"`, not
  `"chaos"`.
- `tests/e2e/wizard.spec.ts:20-23`: `TABS_BY_STEP` puts "Lesson" first for Design, Simulate and
  Failures. The opening-tab assertion at `:55-57` stays and then checks Lesson.

Two more, missed by that search and added on 2026-12-03 (decision 18), setup only, with every
assertion unchanged:

- `tests/e2e/traffic.spec.ts` (`openLiveTraffic`): opens straight on Simulate. Walking there from
  Design opens Lesson, whose measuring starts the engine worker, and the test asserts that the
  worker does not exist before play.
- `tests/e2e/redesign-2.spec.ts`, the slice-2 test "a change to the design asks for one new
  trace…": clicks the Props tab after the step change, because Lesson opens first.

No other test relies on a step's opening tab. `openTab` (`helpers.ts:69-75`) always clicks its
tab, `openTool` sets its tab explicitly, and tests that start on a step through `open()` get
today's `properties` start. The step changes at `chaos.spec.ts:101`, `persistence.spec.ts:112`
and `:153`, `stage-minimap.spec.ts:97`, `stage.spec.ts:222-229` and `:294`, and
`wizard.spec.ts:74` and `:83` go on to read the canvas, the dock or the rail, not the panel. One
of them is at risk without changing: `persistence.spec.ts:118-120` reads canvas text with
`getByText` after `goToStep(page, "design")`, which will now show the Lesson tab. The lesson copy
must not contain "Read-heavy: cache-aside in front of the DB", "click events" or
"URL Shortener (Reference)", or those locators stop being unique.

## Slices

1. **Tracer: isometric ghost, instance cards and paper notes, plus the read-only note fix**
   (criteria 1–9, 31, 32). The thinnest end-to-end proof of phase 2's visual direction: the
   existing `IsoModel` reused at two new sizes, in two node types, on top of a new token pair,
   without touching any graph, store or engine path. One PR, with screenshots of the ghost, an
   expanded node and a note in both themes for the user.
2. **Trace card and its toggle** (10–20, 31, 32). The shared `useRequestTrace` hook, the pure
   `traceRows`, the card as a stage card with its geometry, the unpersisted toggle. It only needs
   phase 1's stage layout. Note (decision 13): at 1024×768 the rail and the card share the left
   column. Measure the open card's height there on the slice-2 branch, with the minimap and the
   chaos timeline shown and hidden, and put the figures and a screenshot in the PR. If the card is
   too small to read, the orchestrator asks the user again before moving it right of the rail,
   where it would meet the chaos timeline (`left: 184px` from md, `ChaosTimeline.tsx:31`) and the
   dock.
3. **Lesson format, pilot lesson and fallback** (21–30, 31, 32). `lessons.ts`, `lib/lesson.ts`,
   the Lesson tab and its test-list updates. It does not depend on slice 2 and can run in parallel
   with it.

## Open questions

None. Decisions 8 to 16 settle every question of the draft.

Raised while folding in decision 10, and left to the user:

- **Opening tab on a page load.** A step change into Design, Simulate or Failures opens Lesson
  (criterion 21). A page load does not: `activeRightTab` is not in `partialize`
  (`appStore.ts:150-155`) and starts at `properties` (`appStore.ts:92`), and `RightPanel.tsx:107`
  keeps a stored tab that the step holds, so a reload on those steps opens Props, as it does today
  on Simulate and Failures. The spec keeps that. Opening Lesson on a load too would mean changing
  that start value, and every e2e that opens on a step through `open()` (`helpers.ts:19-35`) and
  then reads the Props panel without clicking its tab would change with it. That list was not
  measured. Keep today's load behaviour?
