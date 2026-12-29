export const taskFilePrefix = "/api/product-guide/uploads?taskFile=";
export function isTaskFileKey(value: string) {
  return /^\d{4}-(0[1-9]|1[0-2])\/[a-f0-9-]{36}\.(jpg|png|webp|gif|pdf|pptx?)$/.test(value);
}

export function guideFileLink(value: string) {
  if (value.startsWith(taskFilePrefix) && isTaskFileKey(value.slice(taskFilePrefix.length))) return value;
  if (/^\/uploads\/product-guide\/\d{4}-?\d{2}\/[\da-f-]+\.(jpg|png|webp|gif|pdf|pptx?)$/i.test(value)) return value;
  if (!/^https?:\/\//i.test(value) || !URL.canParse(value)) return null;
  const parsed = new URL(value);
  return parsed.username || parsed.password ? null : parsed.href;
}
