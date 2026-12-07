import assert from "node:assert/strict";
import test from "node:test";
import {
  absorbLearning,
  blendSlot,
  cycleWork,
  defaultState,
  durationMinutes,
  forgetDate,
  migrate,
  planBreaks,
  resolveDay,
  resolveOverlaps,
} from "./engine.ts";

test("2/2 cycle around the anchor", () => {
  const anchor = "2026-12-31";
  assert.equal(cycleWork(anchor, anchor, true), true);
  assert.equal(cycleWork("2027-01-01", anchor, true), true);
  assert.equal(cycleWork("2027-01-02", anchor, true), false);
  assert.equal(cycleWork("2027-01-03", anchor, true), false);
  assert.equal(cycleWork("2027-01-04", anchor, true), true);
  assert.equal(cycleWork(anchor, anchor, false), false);
  assert.equal(cycleWork("2026-11-28", anchor, true), cycleWork("2026-11-28", anchor, true));
});

test("default breaks land on the 12 hour shift", () => {
  const state = defaultState();
  assert.equal(durationMinutes("09:00", "21:00"), 720);
  assert.equal(durationMinutes("21:00", "09:00"), 720);
  const placed = planBreaks(state.breaks, state.start, state.end, {}, false);
  assert.deepEqual(
    placed.map((item) => item.offset),
    [115, 274, 446, 590],
  );
});

test("learning nudges the lunch slot and keeps one sample per day", () => {
  const state = defaultState();
  const lunch = state.breaks[1]!;
  let learning = absorbLearning(
    {},
    state.breaks,
    planBreaks(state.breaks, state.start, state.end, {}, false).map((item) =>
      item.id === "lunch" ? { ...item, offset: 360 } : item,
    ),
    720,
    "2027-01-01",
  );
  learning = absorbLearning(
    learning,
    state.breaks,
    planBreaks(state.breaks, state.start, state.end, {}, false).map((item) =>
      item.id === "lunch" ? { ...item, offset: 360 } : item,
    ),
    720,
    "2027-01-01",
  );
  assert.equal(learning.lunch?.samples.length, 1);
  const blend = blendSlot(lunch, learning.lunch, true);
  assert.equal(blend.count, 1);
  learning = absorbLearning(
    learning,
    state.breaks,
    planBreaks(state.breaks, state.start, state.end, {}, false).map((item) =>
      item.id === "lunch" ? { ...item, offset: 360 } : item,
    ),
    720,
    "2027-01-05",
  );
  assert.equal(blendSlot(lunch, learning.lunch, true).at, 42);
  assert.equal(forgetDate(learning, "2027-01-01").lunch?.samples.length, 1);
});

test("day status overrides the cycle", () => {
  const state = defaultState();
  state.days["2027-01-02"] = { status: "extra" };
  state.days["2027-01-01"] = { status: "sick" };
  assert.equal(resolveDay(state, "2027-01-02").work, true);
  assert.equal(resolveDay(state, "2027-01-02").label, "Доп. смена");
  assert.equal(resolveDay(state, "2027-01-01").work, false);
  assert.equal(resolveDay(state, "2026-12-31").work, true);
});

test("overlaps push the later break", () => {
  const placed = resolveOverlaps(
    [
      { id: "a", name: "A", minutes: 30, kind: "rest", offset: 100 },
      { id: "b", name: "B", minutes: 20, kind: "rest", offset: 110 },
    ],
    720,
  );
  assert.equal(placed[1]?.offset, 130);
});

test("legacy settings migrate to stable ids", () => {
  const state = migrate({
    year: 2027,
    anchor: "2026-12-31",
    anchorWork: true,
    start: "09:00",
    end: "21:00",
    breaks: [
      { name: "Перерыв 1", minutes: 10, kind: "rest", at: 16 },
      { name: "Обед", minutes: 30, kind: "lunch", at: 38 },
      { name: "Перерыв 2", minutes: 10, kind: "rest", at: 62 },
      { name: "Перерыв 3", minutes: 10, kind: "rest", at: 82 },
    ],
  });
  assert.deepEqual(
    state.breaks.map((item) => item.id),
    ["b1", "lunch", "b2", "b3"],
  );
  assert.equal(state.learnEnabled, true);
  assert.deepEqual(migrate(state), state);
});
