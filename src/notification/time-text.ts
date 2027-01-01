const IN_VIETNAM = 7 * 60 * 60_000; // no summer time
const DAYS = ['Chủ nhật', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7'];
const two = (part: number) => String(part).padStart(2, '0');

const local = (time: Date) => new Date(time.getTime() + IN_VIETNAM);
export const hourOf = (time: Date) =>
  `${two(local(time).getUTCHours())}:${two(local(time).getUTCMinutes())}`;
const dayOf = (time: Date) => {
  const day = local(time);
  return `${DAYS[day.getUTCDay()]} ${two(day.getUTCDate())}/${two(day.getUTCMonth() + 1)}/${day.getUTCFullYear()}`;
};

/** "14:03, Thứ 2 28/12/2026" */
export const timeText = (time: Date) => `${hourOf(time)}, ${dayOf(time)}`;

/** "09:00–10:00, Thứ 3 29/12/2026", with both days when it goes past midnight. */
export const periodText = (startAt: Date, endAt: Date) =>
  dayOf(startAt) === dayOf(endAt)
    ? `${hourOf(startAt)}–${hourOf(endAt)}, ${dayOf(startAt)}`
    : `${hourOf(startAt)} ${dayOf(startAt)} đến ${hourOf(endAt)} ${dayOf(endAt)}`;
