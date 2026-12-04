import { XMLParser } from 'fast-xml-parser';
import sources from './cyberdash-sources.json' with { type: 'json' };

const CVE = /^CVE-[0-9]{4}-[0-9]{4,19}$/;
const parser = new XMLParser({
  ignoreAttributes: false,
  removeNSPrefix: true,
  parseTagValue: false,
  processEntities: { enabled: true, maxEntitySize: 1_000, maxTotalExpansions: 2_000 },
});
const { isArray } = Array;
const list = value => value == null ? [] : isArray(value) ? value : [value];
const content = value => typeof value === 'string' ? value.trim() : typeof value?.['#text'] === 'string' ? value['#text'].trim() : '';
const isoDate = value => Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const userAgent = 'IntelTerminal3000/1.0 (public security headlines and advisories)';

function publicLink(value, base) {
  if (!value) return null;
  try {
    const url = new URL(value, base);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

async function upstream(url, { signal = AbortSignal.timeout(7_000), headers = {}, follow = false } = {}) {
  const response = await fetch(url, { signal, redirect: follow ? 'follow' : 'manual', headers: { 'User-Agent': userAgent, ...headers } });
  if (!response.ok) throw new Error(`Upstream returned HTTP ${response.status}`);
  return response;
}

async function json(url, options) {
  return (await upstream(url, options)).json();
}

async function getKev() {
  const value = await json('https://raw.githubusercontent.com/cisagov/kev-data/develop/known_exploited_vulnerabilities.json');
  const fields = [
    'cveID', 'vendorProject', 'product', 'vulnerabilityName', 'dateAdded', 'dueDate',
    'requiredAction', 'knownRansomwareCampaignUse', 'cwes',
  ];
  const records = value.vulnerabilities
    .filter(entry => CVE.test(entry.cveID) && isoDate(entry.dateAdded))
    .map(entry => Object.fromEntries(fields.filter(field => field in entry).map(field => [field, entry[field]])));
  if (!records.length) throw new Error('CISA catalog is empty');
  return { records, published_at: value.dateReleased, fetched_at: new Date().toISOString() };
}

export async function limitedFeedText(response, maxBytes = 2_000_000) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let length = 0;
  let xml = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return xml + decoder.decode();
      length += value.byteLength;
      if (length > maxBytes) throw new Error('Feed exceeds size limit');
      xml += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function excerpt(value) {
  const plain = content(value)
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(?:nbsp|#160);/gi, ' ')
    .replace(/\s+/g, ' ').trim();
  return plain.length > 280 ? plain.slice(0, 277).replace(/\s+\S*$/, '') + '…' : plain;
}

export function parseFeed(xml, base, limit = 8) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('Unexpected feed document type');
  const data = parser.parse(xml);
  const feed = data.rss?.channel ?? data.feed ?? data.RDF;
  if (!feed) throw new Error('Source did not return RSS or Atom');
  return list(feed.item ?? feed.entry).flatMap(entry => {
    const alternate = list(entry.link).find(link => typeof link === 'string' || !link?.['@_rel'] || link['@_rel'] === 'alternate');
    const url = publicLink(alternate?.['@_href'] ?? content(alternate), base);
    const title = content(entry.title).slice(0, 350);
    return title && url ? [{
      title, url,
      published_at: isoDate(content(entry.published ?? entry.pubDate ?? entry.updated ?? entry.date)),
      updated_at: isoDate(content(entry.updated)),
      description: excerpt(entry.summary) || excerpt(entry.description) || excerpt(entry.encoded) || excerpt(entry.content),
    }] : [];
  }).sort((a, b) => (Date.parse(b.published_at) || 0) - (Date.parse(a.published_at) || 0)).slice(0, limit);
}

async function vendorPage(id, url, signal) {
  const response = await upstream(url, { signal, follow: true });
  const html = await limitedFeedText(response);
  if (id === 'mikrotikpsirt') {
    const records = [...html.matchAll(/<a\s+href="(\/supportsec\/[^"\s]+)"[^>]*>[\s\S]*?<span[^>]*>([^<]+)<\/span>\s*<span[^>]*>([^<]+)<\/span>[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/gi)];
    if (!records.length) throw new Error('MikroTik advisory list is unavailable');
    return records.slice(0, 10).map(([, href, title, published, summary]) => ({
      title: 'MikroTik · ' + excerpt(title), url: publicLink(href, url),
      description: excerpt(summary), published_at: isoDate(published),
    }));
  }
  const records = [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].flatMap(([, row]) => {
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(match => match[1]);
    const id = cells[0]?.match(/CVE-\d{4}-\d{4,19}/i)?.[0]?.toUpperCase();
    const published = cells[2] && excerpt(cells[2]).match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
    if (!id || !published) return [];
    const [, day, month, year] = published;
    return [{
      title: `${id} · ${excerpt(cells[1])}`,
      url: publicLink(cells[0].match(/href="([^"]+)"/i)?.[1], url) || url,
      published_at: isoDate(`${year}-${month}-${day}`),
    }];
  });
  if (!records.length) throw new Error('Nokia advisory list is unavailable');
  return records.sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at)).slice(0, 10);
}

function cveAdvisory(record) {
  const authority = record?.containers?.cna;
  if (!authority) return null;
  const affected = list(authority.affected).flatMap(product => {
    const name = [product.vendor, product.product].filter(value => value && !['n/a', 'unknown'].includes(value.toLowerCase())).join(' ');
    return list(product.versions).flatMap(version => {
      if (version.status !== 'affected') return [];
      const start = version.version && version.version !== '0' ? version.version : '';
      const end = version.lessThan ? 'before ' + version.lessThan : version.lessThanOrEqual ? 'through ' + version.lessThanOrEqual : '';
      const changes = list(version.changes).map(point => `${point.atLeast}: ${point.status}`).join(', ');
      const range = [start && end ? 'from ' + start : start, end, changes ? 'status changes: ' + changes : ''].filter(Boolean).join(' · ');
      return range && name ? [{product: name.slice(0, 150), range: range.slice(0, 220)}] : [];
    });
  }).slice(0, 20);
  const actions = list(authority.solutions).filter(item => /^en/i.test(item.lang || 'en')).map(item => excerpt(item.value)).filter(Boolean).slice(0, 3);
  const reference = list(authority.references).find(item => list(item.tags).some(tag => ['vendor-advisory', 'patch'].includes(tag)));
  return {
    authority: authority.providerMetadata?.shortName,
    updated_at: record.cveMetadata?.dateUpdated,
    affected, actions,
    url: publicLink(reference?.url) || `https://www.cve.org/CVERecord?id=${record.cveMetadata?.cveId}`,
  };
}

const vendorPages = new Set(['mikrotikpsirt', 'nokiapsirt']);
const registryProducts = {
  ciscocve: ['cisco', 'ios_xe', 'Cisco IOS XE'],
  nokiacve: ['nokia', 'sr_linux', 'Nokia SR Linux'],
};

async function registryHeadlines(id, signal) {
  const [vendor, product, label] = registryProducts[id];
  const result = await json(`https://vulnerability.circl.lu/api/vulnerability/search/${vendor}/${product}?per_page=8`, { signal });
  if (!result.results) throw new Error('Vendor CVE registry is unavailable');
  const rows = result.results.nvd || result.results.fkie_nvd || [];
  return rows.flatMap(([, record]) => CVE.test(record.id) ? [{
    title: `${label} · ${record.id}`, url: `https://nvd.nist.gov/vuln/detail/${record.id}`,
    published_at: isoDate(record.published), updated_at: isoDate(record.lastModified),
  }] : []);
}

export async function publisherHeadlines(id, feed, signal, url) {
  if (vendorPages.has(id)) return vendorPage(id, url, signal);
  if (Object.hasOwn(registryProducts, id)) return registryHeadlines(id, signal);
  if (id === 'hn') {
    const value = await json('https://hn.algolia.com/api/v1/search_by_date?query=cybersecurity&tags=story&hitsPerPage=8', { signal });
    return value.hits.filter(item => item.title && /^[0-9]+$/.test(item.objectID)).map(item => ({
      title: item.title, url: `https://news.ycombinator.com/item?id=${item.objectID}`, published_at: item.created_at,
      description: excerpt(item.story_text),
    }));
  }
  if (id === 'ghsa') {
    const value = await json('https://api.github.com/advisories?type=reviewed&per_page=8&sort=published&direction=desc', { signal });
    return value.flatMap(item => {
      const url = publicLink(item.html_url);
      return item.summary && url ? [{ title: item.summary, url, published_at: item.published_at, updated_at: item.updated_at, description: excerpt(item.description) }] : [];
    });
  }
  const response = await upstream(feed, { signal, follow: true });
  return parseFeed(await limitedFeedText(response), response.url || feed);
}

async function getWire(previous) {
  const signal = AbortSignal.timeout(12_000);
  const oldSources = new Map((previous?.sources || []).map(source => [source.id, source]));
  const results = new Array(sources.length);
  let index = 0;
  // Workers allow six open outbound connections. Reserve a slot for runtime overhead.
  async function collect() {
    while (index < sources.length) {
      const offset = index++;
      const [id, group, name, coverage, url, feed] = sources[offset];
      const info = { id, group, name, coverage, url };
      if (!feed && id !== 'hn' && id !== 'ghsa' && !vendorPages.has(id) && !Object.hasOwn(registryProducts, id)) {
        results[offset] = { ...info, status: id === 'kev' ? 'catalog' : 'link', headlines: [] };
        continue;
      }
      try {
        if (signal.aborted) throw new Error('Feed check timed out');
        const headlines = await publisherHeadlines(id, feed, signal, url);
        results[offset] = { ...info, status: 'feed', headlines, fetched_at: new Date().toISOString() };
      } catch {
        const cached = oldSources.get(id);
        const usable = cached?.headlines.length && Date.now() - Date.parse(cached.fetched_at) < 86_400_000;
        results[offset] = usable
          ? { ...cached, status: 'stale' }
          : { ...info, status: 'unavailable', headlines: [] };
      }
    }
  }
  await Promise.all(Array.from({ length: 5 }, collect));
  return { sources: results, fetched_at: new Date().toISOString() };
}

async function getLookup(cve) {
  const query = encodeURIComponent(cve);
  const [, year, sequence] = cve.split('-');
  const cveRecord = `https://raw.githubusercontent.com/CVEProject/cvelistV5/main/cves/${year}/${sequence.slice(0, -3)}xxx/${cve}.json`;
  const [nvd, epss, published] = await Promise.allSettled([
    json(`https://services.nvd.nist.gov/rest/json/cves/2.0?cveId=${query}`),
    json(`https://api.first.org/data/v1/epss?cve=${query}`),
    json(cveRecord),
  ]);
  const nvdAvailable = isArray(nvd.value?.vulnerabilities);
  const epssAvailable = isArray(epss.value?.data);
  const containers = published.value?.containers;
  if (!nvdAvailable && !epssAvailable && !containers) throw new Error('Scoring sources unavailable');
  const record = nvd.value?.vulnerabilities?.[0]?.cve;
  const score = epss.value?.data?.[0];
  const group = ['cvssMetricV40', 'cvssMetricV31', 'cvssMetricV30', 'cvssMetricV2']
    .map(version => record?.metrics?.[version]).find(metrics => metrics?.length);
  const metric = group?.find(value => value.source === 'nvd@nist.gov') ?? group?.[0];
  let data = metric?.cvssData;
  let source = metric?.source;
  if (!data && containers) {
    // Keep the published authority attached to its score. Prefer the issuing CNA,
    // then an authorized data publisher, using the newest CVSS version available.
    const authorities = [containers.cna, ...(containers.adp || [])].filter(Boolean);
    for (const version of ['cvssV4_0', 'cvssV3_1', 'cvssV3_0', 'cvssV2_0']) {
      const authority = authorities.find(item => item.metrics?.some(entry => Number.isFinite(entry[version]?.baseScore)));
      if (!authority) continue;
      data = authority.metrics.find(entry => Number.isFinite(entry[version]?.baseScore))[version];
      source = authority.providerMetadata?.shortName || 'CVE Program';
      break;
    }
  }
  return {
    cve,
    advisory: cveAdvisory(published.value),
    cvss: data ? {
      version: data.version, score: data.baseScore,
      severity: data.baseSeverity ?? metric?.baseSeverity, source,
    } : null,
    nvd_available: nvdAvailable, nvd_found: Boolean(record),
    epss_available: epssAvailable, epss: score ? { score: score.epss, date: score.date } : null,
  };
}

async function getRadar(token) {
  const value = await json('https://api.cloudflare.com/client/v4/radar/attacks/layer3/top/locations/target?dateRange=7d&limit=20', {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!isArray(value.result?.top_0)) throw new Error('Radar response is incomplete');
  return { configured: true, targets: value.result.top_0, meta: value.result.meta };
}

function apiJson(data, status = 200) {
  return Response.json(data, {
    status,
    headers: { 'Cache-Control': status === 200 ? 'public, max-age=60' : 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}

async function cached(ctx, endpoint, cve, freshSeconds, load) {
  // Use one canonical key per endpoint and CVE so arbitrary query strings cannot bypass the cache.
  const key = new URL(`https://g1ftb0x.com/intel3000/api/cyberdash/${endpoint}`);
  if (endpoint === 'wire') key.searchParams.set('schema', '4');
  if (cve) {
    key.searchParams.set('cve', cve);
    key.searchParams.set('schema', '4');
  }
  const cache = globalThis.caches?.default;
  const previous = await cache?.match(key.href).then(response => response?.json()).catch(() => null);
  if (previous && Date.now() - previous.savedAt < freshSeconds * 1_000) return apiJson(previous.data);
  try {
    const data = await load(previous?.data);
    if (cache) {
      const response = Response.json({ savedAt: Date.now(), data }, {
        headers: { 'Cache-Control': 'public, max-age=86400' },
      });
      ctx.waitUntil(cache.put(key.href, response).catch(() => {}));
    }
    return apiJson(data);
  } catch {
    return previous ? apiJson({ ...previous.data, stale: true }) : apiJson({ detail: 'Upstream data unavailable' }, 502);
  }
}

export function handleCyberdash(request, env, ctx) {
  const url = new URL(request.url);
  const endpoint = url.pathname.split('/').at(-1);
  if (request.method !== 'GET') return apiJson({ detail: 'Method not allowed' }, 405);
  if (endpoint === 'kev') return cached(ctx, endpoint, '', 900, getKev);
  if (endpoint === 'wire') return cached(ctx, endpoint, '', 585, getWire);
  if (endpoint === 'lookup') {
    const cve = (url.searchParams.get('cve') || '').toUpperCase();
    if (!CVE.test(cve)) return apiJson({ detail: 'Enter a valid CVE ID' }, 422);
    return cached(ctx, endpoint, cve, 900, () => getLookup(cve));
  }
  if (endpoint === 'radar') {
    if (!env.CLOUDFLARE_RADAR_TOKEN) return apiJson({ configured: false });
    return cached(ctx, endpoint, '', 900, () => getRadar(env.CLOUDFLARE_RADAR_TOKEN));
  }
  return apiJson({ detail: 'Not found' }, 404);
}
