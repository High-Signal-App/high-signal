function addPlatformAliases(keys, url, host, p) {
  const reddit =
    host === 'redd.it'
      ? p.match(/^\/([a-z0-9]+)\/?$/i)
      : /^(?:old\.|new\.|np\.)?reddit\.com$/.test(host)
        ? p.match(/\/comments\/([a-z0-9]+)/i)
        : null;
  if (reddit) keys.add('reddit:' + reddit[1].toLowerCase());
  if (['youtube.com', 'm.youtube.com', 'youtu.be'].includes(host)) {
    const id =
      host === 'youtu.be'
        ? p.split('/')[1]
        : (url.searchParams.get('v') ?? p.match(/^\/(?:live|shorts|embed)\/([^/]+)/)?.[1]);
    if (id && /^[\w-]{11}$/.test(id)) keys.add('youtube:' + id);
  }
  const status = /^(?:mobile\.)?(?:twitter\.com|x\.com)$/.test(host)
    ? p.match(/\/status\/(\d+)/)
    : null;
  if (status) keys.add('x-status:' + status[1]);
  const hn = url.searchParams.get('id');
  if (host === 'news.ycombinator.com' && p === '/item' && hn && /^\d+$/.test(hn))
    keys.add('hn:' + hn);
}
function normal(url) {
  try {
    const u = new URL(url.replaceAll('&amp;', '&'));
    if (!['http:', 'https:'].includes(u.protocol)) return '';
    u.hash = '';
    u.hostname = u.hostname.replace(/^www\./i, '');
    for (const k of [...u.searchParams.keys()])
      if (/^utm_|^(fbclid|gclid|mc_cid|mc_eid)$/i.test(k)) u.searchParams.delete(k);
    u.searchParams.sort();
    const s = u.host.toLowerCase() + decodeURI(u.pathname).replace(/\/+$/, '') + (u.search || '');
    return s;
  } catch {
    return '';
  }
}
function collect(text, bag) {
  if (typeof text !== 'string') return;
  if (text.trimStart().startsWith('[') || text.trimStart().startsWith('{')) {
    try {
      const obj = JSON.parse(text);
      walk(obj, bag);
      return;
    } catch {}
  }
  for (const match of text.matchAll(/(?<![a-zA-Z0-9])[0-9a-fA-F]{16}(?![a-zA-Z0-9])/g))
    bag.ids.add(match[0].toLowerCase());
  if (text.startsWith('http') && !/\s/.test(text)) addURL(text, bag);
  for (const m of text.matchAll(/https?:\/\/[^\s"'<>\\\]]+/gi)) {
    addURL(m[0], bag);
    addURL(m[0].replace(/[.,;:!?\])}]+$/g, ''), bag);
  }
}
function addURL(u, bag) {
  const n = normal(u);
  if (n) bag.urls.add(n);
  bag.exact.add(u);
}
function walk(obj, bag) {
  if (Array.isArray(obj)) for (const v of obj) walk(v, bag);
  else if (obj && typeof obj === 'object')
    for (const [k, v] of Object.entries(obj)) {
      collect(k, bag);
      walk(v, bag);
    }
  else collect(obj, bag);
}
function aliasKeys(value) {
  if (typeof value !== 'string' || !value || /\s/.test(value)) return [];
  try {
    const input = value.replaceAll('&amp;', '&');
    // main.urls stores a scheme-free normalized URL; main.exact stores original URLs.
    const u = new URL(/^https?:\/\//i.test(input) ? input : 'https://' + input);
    if (!/^https?:$/.test(u.protocol) || u.username || u.password || !u.hostname.includes('.'))
      return [];
    u.hostname = u.hostname.replace(/^www\./i, '');
    u.hash = '';
    const host = u.hostname,
      p = u.pathname;
    const keys = new Set();
    for (const k of [...u.searchParams.keys()]) {
      if (/^utm_|^(ref|fbclid|gclid|mc_cid|mc_eid)$/i.test(k)) u.searchParams.delete(k);
    }
    u.searchParams.sort();
    const encodedPath = p.replace(/\/+$/, '');
    keys.add('url:' + u.host + encodedPath + u.search);
    try {
      keys.add('url:' + u.host + decodeURI(encodedPath) + u.search);
    } catch {}
    addPlatformAliases(keys, u, host, p);
    return keys;
  } catch {
    return [];
  }
}

function documentLinks(value, found) {
  if (typeof value === 'string') {
    if (/^https?:\/\//i.test(value) && !/\s/.test(value)) found.add(value);
  } else if (Array.isArray(value)) {
    for (const v of value) documentLinks(v, found);
  } else if (value && typeof value === 'object') {
    for (const [key, v] of Object.entries(value)) {
      if (
        typeof v === 'object' ||
        /url|link|href|permalink|retrievedFrom|discussion|canonical|redirect|original|source|external/i.test(
          key
        )
      ) {
        documentLinks(v, found);
      }
    }
  }
}

function asJson(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export { normal, collect, walk, aliasKeys, documentLinks, asJson };

export function rawReferenceGraph(table, row) {
  const input = new Set([row.source_url ?? row.canonical_url]);
  const parsed = table === 'source_documents' ? asJson(row.parsed_fields) : null;
  if (table === 'source_documents') {
    documentLinks(parsed, input);
    documentLinks(asJson(row.raw_json), input);
    const embedded = row.document_key?.match(/https?:\/\/[^\s]+/i)?.[0];
    if (embedded) input.add(embedded);
  }
  const keys = new Set();
  for (const url of input)
    if (typeof url === 'string') {
      keys.add('exact:' + url);
      for (const k of aliasKeys(url)) keys.add(k);
    }
  const peer = table === 'events' ? row.source_document_id : parsed?.eventId;
  return { keys, peer: typeof peer === 'string' && peer !== row.id ? peer : null };
}
