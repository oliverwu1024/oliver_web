/**
 * When each job runs, in the timezone it is anchored to. Comparing wall-clock
 * time in that timezone every minute means daylight saving needs no handling.
 * days: 0 = Sunday … 6 = Saturday. dayOfMonth limits a job to that date.
 */
const WEEKDAYS = [1, 2, 3, 4, 5];

export const SCHEDULE = [
  { job: "us-close", tz: "America/New_York", at: "16:30", days: WEEKDAYS },
  { job: "asia", tz: "Asia/Tokyo", at: "11:00", days: WEEKDAYS }, // the TAIEX opens at 10:00 and the Hang Seng at 10:30 Tokyo time, so both have traded a while
  { job: "us-pre", tz: "America/New_York", at: "08:30", days: WEEKDAYS },
  { job: "weekend", tz: "Australia/Melbourne", at: "09:00", days: [0, 6] },
  { job: "preview", tz: "Australia/Melbourne", at: "08:30", days: [1] },
  { job: "weekly", tz: "Australia/Melbourne", at: "18:00", days: [0] },
  { job: "backup", tz: "Australia/Melbourne", at: "17:30", days: [0] },
  // Evenly apart all year, so in UTC: 1 and 7, am and pm, in Melbourne's summer.
  ...["02:00", "08:00", "14:00", "20:00"].map((at) => ({ job: "snapshot", tz: "UTC", at })),
  { job: "monthly", tz: "Australia/Melbourne", at: "18:00", dayOfMonth: 1 },
];

const ALERT_MINUTE = 5; // every hour at :05
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** @type {Map<string, Intl.DateTimeFormat>} */
const formatters = new Map();

/** Wall-clock parts of a moment in a timezone. @param {Date} date @param {string} tz */
export function localParts(date, tz) {
  /** @type {Record<string, string>} */
  const p = {};
  let fmt = formatters.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: tz, weekday: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    });
    formatters.set(tz, fmt);
  }
  for (const x of fmt.formatToParts(date)) p[x.type] = x.value;
  return { weekday: DAY_NAMES.indexOf(p.weekday), day: Number(p.day), time: `${p.hour}:${p.minute}` };
}

/** Every minute of normal US trading hours. The site checks holidays and early closes itself. @param {Date} date */
export function ordersDue(date) {
  const ny = localParts(date, "America/New_York");
  return ny.weekday >= 1 && ny.weekday <= 5 && ny.time >= "09:30" && ny.time < "16:05";
}

/** Jobs due in the minute containing `date`. @param {Date} date @returns {string[]} */
export function dueJobs(date) {
  const due = date.getUTCMinutes() === ALERT_MINUTE ? ["alerts"] : [];
  for (const s of SCHEDULE) {
    const now = localParts(date, s.tz);
    if (now.time !== s.at) continue;
    if (s.days && !s.days.includes(now.weekday)) continue;
    if (s.dayOfMonth && s.dayOfMonth !== now.day) continue;
    due.push(s.job);
  }
  return due;
}
