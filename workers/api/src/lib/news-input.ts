import { z } from 'zod';

const newsDate = z
  .union([z.iso.date(), z.iso.datetime({ offset: true })])
  .describe('A UTC calendar date or an ISO timestamp with a timezone.');

export const newsListInput = z.object({
  since: newsDate.optional().describe('Inclusive publication time.'),
  until: newsDate.optional().describe('Exclusive publication time.'),
  source: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .regex(/^[a-z0-9._:-]+$/i)
    .optional()
    .describe('Source family or exact collector ID, such as news or news:bbc.'),
  query: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .optional()
    .describe(
      'Literal topic or entity text in the headline, collected excerpt, or entity ID/name.'
    ),
  cursor: z
    .string()
    .min(1)
    .max(512)
    .optional()
    .describe('Pass nextCursor from the previous page with the same filters.'),
  limit: z.number().int().min(1).max(50).default(50),
});

export const newsIdInput = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[a-z0-9][a-z0-9._:-]*$/i)
  .describe('A retained record ID from list_news or a Daily Brief source reference.');
