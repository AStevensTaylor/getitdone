// Dates in words where Hermes has no Intl, as on Linux and maybe elsewhere. Only the forms the app uses, in English and
// with a 24-hour clock.

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function fillInDates(timeZone: string): void {
  if (typeof Intl !== "undefined" && typeof Intl.DateTimeFormat === "function") return;
  Object.assign(globalThis, { Intl: { DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone }) }) } });
  const two = (n: number) => String(n).padStart(2, "0");
  Date.prototype.toLocaleTimeString = function () {
    return `${two(this.getHours())}:${two(this.getMinutes())}`;
  };
  Date.prototype.toLocaleDateString = function (_locales?: unknown, o: Intl.DateTimeFormatOptions = {}) {
    const day = DAYS[this.getDay()]!, month = MONTHS[this.getMonth()]!;
    const date = [o.day && this.getDate(), o.month && (o.month === "short" ? month.slice(0, 3) : month)].filter(Boolean).join(" ");
    return [o.weekday && (o.weekday === "short" ? day.slice(0, 3) : day), date].filter(Boolean).join(" ") || `${this.getDate()} ${month} ${this.getFullYear()}`;
  };
  Number.prototype.toLocaleString = function () {
    return String(this).replace(/\B(?<!\.\d*)(?=(\d{3})+(?!\d))/g, ",");
  };
}
