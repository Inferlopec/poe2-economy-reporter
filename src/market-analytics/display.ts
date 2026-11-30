export function display(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return "N/A";
  return value !== 0 && Math.abs(value) < 0.5 * 10 ** -digits
    ? value.toExponential(2) : value.toFixed(digits).replace(/(\.\d*?[1-9])0+$|\.0+$/, "$1");
}

export function formatTime(time: number, timezone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: timezone, year: "numeric", month: "short", day: "2-digit",
    hour: "2-digit", minute: "2-digit", timeZoneName: "short" }).format(time);
}
