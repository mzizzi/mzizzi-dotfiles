import assert from "node:assert/strict";
import test from "node:test";

let nextRun;
try {
  ({ nextRun } = await import("../extensions/cron/schedule.js"));
} catch (error) {
  if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
}
const scheduleTest = (name, fn) =>
  test(name, { skip: !nextRun && "Install the root dependencies for croner" }, fn);

function inTimeZone(t, zone) {
  const previous = process.env.TZ;
  process.env.TZ = zone;
  t.after(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });
}
const runs = (cron, after, count) => {
  const found = [Date.parse(after)];
  for (let i = 0; i < count; i++) found.push(nextRun(cron, found.at(-1)));
  return found.slice(1).map((time) => new Date(time).toISOString());
};

scheduleTest("matches 5 fields in local time, strictly after the start", (t) => {
  inTimeZone(t, "America/New_York");
  assert.deepEqual(runs("30 9 * * 1-5", "2026-01-02T14:30:00.000Z", 2), [
    "2026-01-05T14:30:00.000Z",
    "2026-01-06T14:30:00.000Z",
  ]);
  assert.deepEqual(runs("*/20 * * * *", "2026-01-02T14:39:59.999Z", 2), [
    "2026-01-02T14:40:00.000Z",
    "2026-01-02T15:00:00.000Z",
  ]);
});

scheduleTest("day-of-month and day-of-week match either", (t) => {
  inTimeZone(t, "UTC");
  assert.deepEqual(runs("0 0 15 * 1", "2026-06-09T00:00:00Z", 3), [
    "2026-06-15T00:00:00.000Z",
    "2026-06-22T00:00:00.000Z",
    "2026-06-29T00:00:00.000Z",
  ]);
});

scheduleTest("keeps local time across daylight saving changes", (t) => {
  inTimeZone(t, "America/New_York");
  // Clocks go from 02:00 to 03:00 on 2026-03-08 and from 02:00 to 01:00 on 2026-11-01.
  assert.deepEqual(runs("0 9 * * *", "2026-03-07T12:00:00Z", 2), [
    "2026-03-07T14:00:00.000Z",
    "2026-03-08T13:00:00.000Z",
  ]);
  assert.deepEqual(
    runs("30 2 * * *", "2026-03-07T12:00:00Z", 2),
    ["2026-03-08T07:00:00.000Z", "2026-03-09T06:30:00.000Z"],
    "a daily time in the skipped hour runs when the hour ends",
  );
  assert.deepEqual(
    runs("30 1 * * *", "2026-11-01T04:00:00Z", 2),
    ["2026-11-01T05:30:00.000Z", "2026-11-02T06:30:00.000Z"],
    "a daily time in the repeated hour runs once",
  );
  assert.deepEqual(
    runs("0 * * * *", "2026-11-01T04:30:00Z", 3),
    [
      "2026-11-01T05:00:00.000Z",
      "2026-11-01T06:00:00.000Z",
      "2026-11-01T07:00:00.000Z",
    ],
    "an hourly job runs in both passes",
  );
});

scheduleTest("rejects other formats, bad values and dates that never occur", () => {
  for (const cron of [
    "",
    "* * * *",
    "0 * * * * *",
    "0 0 * * * * 2030",
    "@hourly",
    "2030-01-01T00:00:00",
  ])
    assert.throws(() => nextRun(cron, 0), /use 5 fields/, cron);
  for (const cron of [
    "60 * * * *",
    "* 24 * * *",
    "* * 0 * *",
    "* * * 13 *",
    "* * * * 8",
    "*/0 * * * *",
    "every day at nine am",
    "2030-01-01T00:00:00 * * * *",
  ])
    assert.throws(() => nextRun(cron, 0), /Invalid cron expression/, cron);
  assert.throws(() => nextRun("0 0 30 2 *", 0), /never matches/);
});
