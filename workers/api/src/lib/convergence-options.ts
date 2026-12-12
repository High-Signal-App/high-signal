function boundedNumber(
  params: URLSearchParams,
  key: string,
  fallback: number,
  min: number,
  max: number
) {
  const value = Number(params.get(key) ?? fallback);
  return Number.isNaN(value) ? fallback : Math.min(Math.max(value, min), max);
}

export function convergenceOptions(params: URLSearchParams) {
  return {
    hours: boundedNumber(params, 'hours', 24, 1, 24 * 30),
    minSources: boundedNumber(params, 'min_sources', 3, 2, 10),
    limit: Math.trunc(boundedNumber(params, 'limit', 50, 1, 200)),
  };
}
