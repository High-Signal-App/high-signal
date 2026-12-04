export function dailyPublicationStatus(
  fetcher?: typeof fetch,
  now?: Date
): Promise<{ ready: boolean; existing: boolean }>;
