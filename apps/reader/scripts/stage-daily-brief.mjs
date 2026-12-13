import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const [build, output, inputFile] = process.argv.slice(2).map((path) => resolve(path));
const input = JSON.parse(readFileSync(inputFile, 'utf8'));
const edition = new Date(`${input.editionDay}T12:00:00Z`);
if (
  !Number.isFinite(edition.valueOf()) ||
  edition.toISOString().slice(0, 10) !== input.editionDay
) {
  throw new Error('Invalid Brief edition date');
}
edition.setUTCDate(edition.getUTCDate() - 1);
const yesterday = edition.toISOString().slice(0, 10);
const pairs = new Set(input.entries.map(({ day, brief }) => `${day}/${brief.region}`));
const regions = input.entries.filter(({ day }) => day === 'today').map(({ brief }) => brief.region);
if (
  input.entries.length !== 20 ||
  pairs.size !== 20 ||
  regions.length !== 10 ||
  !regions.includes('global') ||
  !regions.every((region) => /^[a-z-]+$/.test(region) && pairs.has(`yesterday/${region}`))
) {
  throw new Error('Expected twenty distinct daily brief variants');
}

const daily = resolve(output, 'daily');
const sitemapEntries = [];
for (const { day, brief } of input.entries) {
  if (brief.editionDate !== (day === 'yesterday' ? yesterday : input.editionDay)) {
    throw new Error(
      `Edition date is outside the public publication window: ${day}/${brief.region}`
    );
  }
  const relative =
    day === 'today' && brief.region === 'global' ? 'index.html' : `${day}/${brief.region}.html`;
  const publicPath = relative === 'index.html' ? '' : relative.slice(0, -'.html'.length);
  sitemapEntries.push(
    `  <url><loc>https://highsignal.app/daily/${publicPath}</loc><lastmod>${brief.editionDate}</lastmod></url>`
  );
  const html = readFileSync(resolve(build, relative), 'utf8');
  if (
    !html.includes(`data-edition-date="${brief.editionDate}"`) ||
    !html.includes(`data-region="${brief.region}"`)
  ) {
    throw new Error(`Missing or incorrect published page: ${relative}`);
  }
  if (
    /<script[^>]*src=["'][^"']*(?:\/studio-footer\/|posthog|ingest\.sassmaker\.com)/i.test(html)
  ) {
    throw new Error(`Telemetry script in static Brief: ${relative}`);
  }
}
// Build jobs use a fresh output directory. A pre-existing directory may contain stale files.
mkdirSync(output);
mkdirSync(daily);
for (const path of [
  'index.html',
  'today',
  'yesterday',
  '_astro',
  'favicon.svg',
  'apple-touch-icon.png',
  'footer-art',
]) {
  cpSync(resolve(build, path), resolve(daily, path), { recursive: true });
}
cpSync(resolve(build, 'reader-artifacts/brief/today/global.md'), resolve(daily, 'index.md'));
writeFileSync(
  resolve(daily, 'sitemap.xml'),
  [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...sitemapEntries,
    '</urlset>',
    '',
  ].join('\n')
);
writeFileSync(resolve(daily, 'published.json'), JSON.stringify({ editionDate: input.editionDay }));
writeFileSync(
  resolve(output, '404.html'),
  '<!doctype html><meta charset="utf-8"><title>Page not found — High Signal</title><h1>Page not found</h1><a href="/daily/">Read the Daily Brief</a>'
);
writeFileSync(
  resolve(output, '_headers'),
  "/daily/published.json\n  Cache-Control: no-cache\n/daily/*\n  Content-Security-Policy: connect-src 'none'\n/daily/index.md\n  Content-Type: text/markdown; charset=UTF-8\n"
);
console.log(`Staged the ${input.editionDay} Brief as static files.`);
