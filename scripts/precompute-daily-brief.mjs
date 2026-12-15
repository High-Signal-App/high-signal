#!/usr/bin/env node
import { dailyPublicationStatus } from '../apps/reader/scripts/check-daily-publication.mjs';
import { researchCommunityBrief } from './research-community-brief.mjs';

const API = process.env.API_BASE ?? 'https://api.highsignal.app';
const token = process.env.ADMIN_TOKEN;

if (!token) throw new Error('ADMIN_TOKEN is required');

// The static edition and its backing candidate are immutable for the published day.
// If its marker is temporarily unreadable, the bounded validation slots can still
// recover a missing candidate and the reader keeps the previous asset.
const production = new URL(API).origin === 'https://api.highsignal.app';
if (production && !(await dailyPublicationStatus()).ready) {
  console.log('[brief-precompute] The current static edition is already published');
  process.exit(0);
}

let researchError;
try {
  const research = await researchCommunityBrief({ api: API, token });
  console.log(`[community-research] ${JSON.stringify(research)}`);
} catch (error) {
  researchError = error;
  console.error(`[community-research] ${error.message}`);
}

const response = await fetch(`${API.replace(/\/$/, '')}/admin/brief/precompute`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${token}` },
});
const body = await response.json().catch(() => ({}));

if (!response.ok || body?.globalPublished !== true) {
  throw new Error(`global brief precompute failed (${response.status}): ${JSON.stringify(body)}`);
}

const global = body.regions?.find((region) => region.region === 'global');
console.log(
  `[brief-precompute] ${body.date} global published ${JSON.stringify(global?.counts ?? {})}`
);
if (researchError) throw researchError;
