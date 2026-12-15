import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export async function verifiedStaticDay(fetcher = fetch, now = new Date()) {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
  const options = { cache: 'no-store', signal: AbortSignal.timeout(15_000) };
  const [marker, page] = await Promise.all(
    ['published.json', ''].map((path) =>
      fetcher(`https://highsignal.app/daily/${path}?verify=receipt-${now.getTime()}`, options)
    )
  );
  if (!marker.ok || !page.ok) throw new Error('Cannot verify both public static assets');
  const { editionDate } = await marker.json();
  if (editionDate !== day || !(await page.text()).includes(`data-edition-date="${day}"`)) {
    throw new Error('The public marker and HTML must both carry the current IST day');
  }
  return day;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const day = await verifiedStaticDay();
  execFileSync(
    'pnpm',
    [
      '--filter',
      '@high-signal/web',
      'exec',
      'wrangler',
      'kv',
      'key',
      'put',
      'brief:verified-static-day:v1',
      day,
      '--binding',
      'BRIEF_CACHE',
      '--remote',
      '--ttl',
      '172800',
      '--config',
      '../../workers/api/wrangler.toml',
    ],
    { stdio: 'inherit' }
  );
}
