import { addDuration } from "./dates.js";

export function parseReminder(input, now = new Date()) {
  return addDuration(now, input);
}

export function isDue(reminderAt, now = new Date()) {
  return new Date(reminderAt).getTime() <= now.getTime();
}
