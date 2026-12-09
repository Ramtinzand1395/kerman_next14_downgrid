const tehranClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Tehran",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

export function getShippingCountdown(now: Date) {
  const [hours, minutes, seconds] = tehranClock.format(now).split(":").map(Number);
  const elapsed = hours * 3600 + minutes * 60 + seconds;
  const untilNoon = 12 * 3600 - elapsed;

  return {
    secondsRemaining: untilNoon > 0 ? untilNoon : untilNoon + 24 * 3600,
    isTomorrow: untilNoon <= 0,
  };
}
