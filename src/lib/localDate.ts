// Board chips and the calendar display the local day. Date-only ISO strings
// otherwise parse as UTC midnight, which can put an edit on the previous day.
export function localDateValue(timestamp?: number) {
  if (timestamp === undefined) return "";
  const date = new Date(timestamp);
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function localMidnight(value: string) {
  return new Date(value + "T00:00:00").getTime();
}
