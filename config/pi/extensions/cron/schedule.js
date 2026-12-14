import { Cron } from "croner";

/**
 * First local-time match of a 5-field cron expression strictly after `after`.
 * Throws if the expression is invalid or never matches.
 * @param {string} cron
 * @param {number} after epoch milliseconds
 * @returns {number} epoch milliseconds
 */
export function nextRun(cron, after) {
  // Croner also accepts seconds, years, @nicknames and ISO dates.
  if (cron.trim().split(/\s+/).length !== 5)
    throw new Error(
      `Invalid cron expression ${JSON.stringify(cron)}: use 5 fields, minute hour day-of-month month day-of-week.`,
    );
  let next;
  try {
    next = new Cron(cron).nextRun(new Date(after));
  } catch (error) {
    throw new Error(
      `Invalid cron expression ${JSON.stringify(cron)}: ${error.message}`,
    );
  }
  if (!next)
    throw new Error(`Cron expression ${JSON.stringify(cron)} never matches.`);
  return next.getTime();
}
