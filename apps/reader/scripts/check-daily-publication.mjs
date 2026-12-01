import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export async function isDailyPublicationReady(fetcher = fetch, now = new Date()) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
  const response = await fetcher('https://highsignal.app/daily/published.json', {
    cache: 'no-store',
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 404) return true;
  if (!response.ok)
    throw new Error(`Unable to confirm the last daily publication (${response.status})`);
  const { editionDate } = await response.json();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(editionDate)) throw new Error('Invalid daily publication marker');
  return editionDate < today;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  appendFileSync(process.env.GITHUB_OUTPUT, `ready=${await isDailyPublicationReady()}\n`);
}
