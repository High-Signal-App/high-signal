import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { dailyPublicationStatus } from '../../../packages/shared/daily-publication-status.mjs';
export { dailyPublicationStatus };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { ready, existing } = await dailyPublicationStatus();
  appendFileSync(process.env.GITHUB_OUTPUT, `ready=${ready}\nexisting=${existing}\n`);
}
