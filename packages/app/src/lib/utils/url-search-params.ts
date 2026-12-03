export type UrlSearchParamValue = string | number | boolean | null | undefined;

export function setOrDeleteSearchParam(
  params: URLSearchParams,
  key: string,
  value: UrlSearchParamValue,
): void {
  if (value === null || value === undefined || value === '') {
    params.delete(key);
    return;
  }
  params.set(key, String(value));
}
