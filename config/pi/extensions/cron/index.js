import { registerCron } from "./jobs.js";
import { nextRun } from "./schedule.js";

/** @param {import("@earendil-works/pi-coding-agent").ExtensionAPI} pi */
export default (pi) => registerCron(pi, nextRun);
