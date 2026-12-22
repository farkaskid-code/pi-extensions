export function parseReminder(input, now = new Date()) {
  const text = String(input).trim();
  const match = /^(\d+)([mhd])$/.exec(text);
  if (!match) throw new Error("Invalid reminder duration");
  const amount = Number(match[1]);
  const unit = match[2];
  const ms =
    unit === "m"
      ? amount * 60_000
      : unit === "h"
        ? amount * 3_600_000
        : amount * 3_600_000;
  return new Date(now.getTime() + ms);
}

export function isDue(reminderAt, now = new Date()) {
  return new Date(reminderAt).getTime() <= now.getTime();
}
