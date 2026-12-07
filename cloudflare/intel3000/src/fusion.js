/** INTEL FUSION runs in its own SQLite Durable Object. */
import { DurableObject } from 'cloudflare:workers';
import publishers from './cyberdash-sources.json' with { type: 'json' };
import catalog from './fusion-catalog.json' with { type: 'json' };
import { parseFeed, limitedFeedText, publisherHeadlines } from './cyberdash.js';
import { reportPdf } from './fusion-pdf.js';

const prefix = '/api/fusion/v1/';
const readerCookie = '__Secure-fusion_reader';
const readerSessionSeconds = 14 * 86400;
const windows = {recent: 604800, '10m': 600, '1h': 3600, '6h': 21600, '24h': 86400, '7d': 604800};
const severity = {any: 0, unknown: 0, low: 1, moderate: 2, medium: 2, high: 3, critical: 4};
const {PRESETS, WIDGETS, ADDITIONAL, CHAT_ALIASES, ORIGINS, COUNTRIES} = catalog;
const cvePattern = /^CVE-[0-9]{4}-[0-9]{4,19}$/;
const filterFields = ['keywords', 'exclusions', 'vendors', 'products', 'cves', 'asns', 'regions'];
const selectable = new Set(['ciscocve', 'nokiacve', 'mikrotikpsirt', 'nokiapsirt', 'hn']);
const source = (id, group, name, url, feed, kind, interval = 600) => ({
  id, group, name, url, feed, kind, interval, origin: ORIGINS[id] || id,
  integrations: publishers.some(item => item[0] === id) ?
    ['Cyberdash', ...(CHAT_ALIASES.includes(id) ? ['G1ftCh4t'] : [])] :
    [id.startsWith('chat-') ? 'G1ftCh4t' : 'INTEL FUSION'],
});
const standard = [
  ...publishers.map(([id, group, name, , url, feed]) => source(id, group, name, url, feed,
    ['kev', 'ghsa'].includes(id) ? id : feed ? 'rss' : selectable.has(id) ? 'existing' : 'reference', id === 'kev' ? 900 : 600)),
  ...ADDITIONAL.map(([id, group, name, url, feed]) =>
    source(id, group, name, url, feed, feed ? 'rss' : id.includes('rpki') ? 'rpki' : 'routing', feed ? 600 : 1800)),
];
const sourceIds = new Set(standard.map(item => item.id));
const defaultWidgets = Object.keys(WIDGETS).map(kind => ({kind, width: ['ticker', 'map'].includes(kind) ? 2 : 1, height: 300}));
const encoder = new TextEncoder();
const headers = {'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff'};
const json = (value, status = 200) => Response.json(value, {status, headers});
const error = (detail, status = 422) => json({detail}, status);
const asText = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const iso = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const latest = value => new Date(value).toISOString();
const clean = value => asText(value, 5000).replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500);

async function digest(text) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)))].map(x => x.toString(16).padStart(2, '0')).join('');
}

async function bearerRole(request, env) {
  const token = request.headers.get('Authorization')?.match(/^Bearer ([\x21-\x7e]{24,256})$/)?.[1];
  if (!token) return '';
  const tokenHash = await digest(token);
  const matches = expected => expected?.length === 64 && [...tokenHash].reduce((diff, ch, i) => diff | (ch.charCodeAt(0) ^ expected.charCodeAt(i)), 0) === 0;
  if (env.FUSION_EDITOR_TOKEN && matches(await digest(env.FUSION_EDITOR_TOKEN))) return 'editor';
  if (env.FUSION_READ_TOKEN && matches(await digest(env.FUSION_READ_TOKEN))) return 'reader';
  if (Date.now() < Number(env.FUSION_SMOKE_EXPIRES) && matches(env.FUSION_SMOKE_SHA256)) return 'smoke';
  return '';
}

function readerSessionKey(secret) {
  return crypto.subtle.importKey('raw', encoder.encode(secret), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign', 'verify']);
}

const sessionMessage = expiry => encoder.encode('intel-fusion-reader-session:' + expiry);

function sessionResponse(value, maxAge) {
  const cookie = `${readerCookie}=${value}; Path=/intel3000/api/fusion/v1/; Max-Age=${maxAge}; Secure; HttpOnly; SameSite=Strict`;
  return new Response(null, {status: 204, headers: {...headers, 'Set-Cookie': cookie}});
}

async function readerSession(request, env) {
  if (request.headers.get('X-Fusion-Session') !== '1') return error('Browser session request required', 403);
  if (request.method === 'DELETE') return sessionResponse('', 0);
  if (request.method !== 'POST') return error('Method not allowed', 405);
  if (await bearerRole(request, env) !== 'reader') return error('Use the Fusion read-only token to remember this browser', 403);
  const expiry = String(Math.floor(Date.now() / 1000) + readerSessionSeconds);
  const signed = await crypto.subtle.sign('HMAC', await readerSessionKey(env.FUSION_READ_TOKEN), sessionMessage(expiry));
  const signature = Array.from(new Uint8Array(signed), byte => byte.toString(16).padStart(2, '0')).join('');
  return sessionResponse(expiry + '.' + signature, readerSessionSeconds);
}

async function hasReaderSession(request, env) {
  if (!env.FUSION_READ_TOKEN) return false;
  const cookie = request.headers.get('Cookie')?.split(';').find(item => item.trimStart().startsWith(readerCookie + '='));
  const match = cookie?.trim().slice(readerCookie.length + 1).match(/^(\d{10,12})\.([0-9a-f]{64})$/);
  if (!match || Number(match[1]) <= Math.floor(Date.now() / 1000)) return false;
  const signature = Uint8Array.from(match[2].match(/../g), pair => parseInt(pair, 16));
  return crypto.subtle.verify('HMAC', await readerSessionKey(env.FUSION_READ_TOKEN), signature, sessionMessage(match[1]));
}

export async function handleFusion(request, env) {
  if (new URL(request.url).pathname === prefix + 'session') return readerSession(request, env);
  const authorization = request.headers.has('Authorization');
  let access = await bearerRole(request, env);
  if (!authorization && await hasReaderSession(request, env)) access = 'reader';
  if (!access) return error('INTEL FUSION access required', request.headers.has('Authorization') ? 403 : 401);
  if (request.method !== 'GET' && access !== 'editor') return error('Editor access required', 403);
  const authorizedHeaders = new Headers(request.headers);
  authorizedHeaders.delete('Authorization');
  authorizedHeaders.delete('Cookie');
  authorizedHeaders.set('X-Internal-Fusion-Role', access === 'smoke' ? 'reader' : access);
  return env.FUSION_STORE.getByName('intel-fusion').fetch(new Request(request, {headers: authorizedHeaders}));
}

export async function scheduleFusion(env) {
  await env.FUSION_STORE.getByName('intel-fusion').enqueue();
}

function preset(id, name, keywords) {
  return {id, name, preset: true, keywords, sources: [], custom_feeds: [], exclusions: [], vendors: [], products: [],
    cves: [], asns: [], regions: [], severity: 'any', refresh_minutes: 10, notifications: 'off', widgets: defaultWidgets};
}

function publicFeed(value) {
  const url = new URL(value);
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  const g1ftHost = /(?:^|\.)(?:g1ftb0x\.com|g1ft\.chatgpt\.site)$/.test(host);
  const feedPath = /(?:^|\/)(?:feeds?|rss|atom)(?:\/|$)|\.(?:rss|atom|xml)$/i.test(url.pathname);
  const fusionPath = /(?:^|\/)(?:intel-fusion|fusion)(?:\/|\.html|$)/i.test(url.pathname);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash ||
      !/^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]+$/.test(host) ||
      /(?:^|\.)(?:localhost|local|internal|home|onion|lan|test|invalid|example)$/.test(host) ||
      (g1ftHost ? !feedPath || fusionPath : /(?:^|\.)(?:workers\.dev|chatgpt\.site)$/.test(host)) ||
      [...url.searchParams.keys()].some(key => /(?:^|[_-])(?:key|token|secret|password|auth|sig|signature|apikey)(?:$|[_-])/i.test(key))) {
    throw new Error('Use a public HTTPS publisher feed URL without credentials.');
  }
  return url.href;
}

async function requestConfig(request) {
  const raw = await limitedFeedText(request, 40_000);
  const value = JSON.parse(raw);
  if (!value || typeof value !== 'object') throw new Error('A dashboard configuration is required.');
  const name = asText(value.name, 90);
  if (!name) throw new Error('A dashboard name is required.');
  const config = preset(null, name, []);
  delete config.id;
  delete config.preset;
  for (const field of filterFields) {
    if (Array.isArray(value[field])) config[field] = [...new Set(value[field].slice(0, 60).map(term => asText(term, 120)).filter(Boolean))];
  }
  if (config.cves.some(term => !cvePattern.test(term.toUpperCase())) || config.asns.some(term => !/^(?:AS)?[0-9]{1,10}$/i.test(term))) {
    throw new Error('Use valid CVE and ASN filters.');
  }
  if (Array.isArray(value.sources)) config.sources = [...new Set(value.sources.filter(id => sourceIds.has(id)))];
  if (Array.isArray(value.custom_feeds)) {
    config.custom_feeds = value.custom_feeds.slice(0, 10).map(feed => ({
      name: asText(feed?.name, 90) || 'Custom publisher',
      url: publicFeed(asText(feed?.url, 500)),
    }));
  }
  config.severity = Object.hasOwn(severity, value.severity) && value.severity !== 'unknown' ? value.severity : 'any';
  if (Number.isInteger(value.refresh_minutes)) config.refresh_minutes = Math.max(1, Math.min(120, value.refresh_minutes));
  if (['off', 'emergency', 'delta'].includes(value.notifications)) config.notifications = value.notifications;
  if (Array.isArray(value.widgets)) {
    config.widgets = [...new Map(value.widgets.filter(widget => Object.hasOwn(WIDGETS, widget?.kind)).map(widget => [widget.kind, {
      kind: widget.kind, width: Math.max(1, Math.min(3, Math.round(Number(widget.width)) || 1)),
      height: Math.max(200, Math.min(850, Math.round(Number(widget.height)) || 300)),
    }])).values()];
  }
  return config;
}

function customSources(dashboards) {
  const urls = new Map();
  for (const dashboard of dashboards) {
    for (const feed of dashboard.custom_feeds) {
      const id = 'custom:' + feed.url;
      urls.set(id, {...source(id, 'Custom', feed.name, feed.url, feed.url, 'custom'), origin: new URL(feed.url).hostname});
    }
  }
  return urls;
}

function dateRetry(value, base) {
  if (!value) return base;
  const seconds = /^\d+$/.test(value) ? Number(value) : (Date.parse(value) - Date.now()) / 1000;
  return Math.max(base, Math.min(604800, seconds || 0));
}

async function upstream(source, prior) {
  const requestHeaders = {'User-Agent': 'IntelFusion/1.0'};
  if (prior.etag) requestHeaders['If-None-Match'] = prior.etag;
  if (prior.modified) requestHeaders['If-Modified-Since'] = prior.modified;
  const signal = AbortSignal.timeout(7000);
  const samplePrefix = '132.147.146.0/24';
  const urls = {
    kev: 'https://raw.githubusercontent.com/cisagov/kev-data/develop/known_exploited_vulnerabilities.json',
    ghsa: 'https://api.github.com/advisories?type=reviewed&per_page=30&sort=updated&direction=desc',
    routing: 'https://stat.ripe.net/data/routing-status/data.json?resource=AS26077',
    rpki: 'https://stat.ripe.net/data/rpki-validation/data.json?resource=26077&prefix=' + encodeURIComponent(samplePrefix),
  };
  if (source.kind === 'existing') return {items: await publisherHeadlines(source.id, source.feed, signal, source.url)};
  const response = await fetch(urls[source.kind] || source.feed, {
    headers: requestHeaders, signal, redirect: source.kind === 'custom' ? 'error' : 'follow',
  });
  if (response.status === 304) return {items: [], etag: prior.etag, modified: prior.modified};
  if (!response.ok) {
    await response.body?.cancel();
    throw Object.assign(new Error('HTTP ' + response.status), {retry: response.headers.get('Retry-After')});
  }
  const text = await limitedFeedText(response);
  const validators = {etag: response.headers.get('ETag'), modified: response.headers.get('Last-Modified')};
  if (['rss', 'custom'].includes(source.kind)) return {items: parseFeed(text, response.url || source.feed, 40), ...validators};
  const data = JSON.parse(text);
  let items;
  if (source.kind === 'kev') {
    if (!data.vulnerabilities?.length) throw new Error('Empty KEV catalog');
    // Keep the latest additions plus any older entry updated in the retained catalog window.
    const cutoff = latest(Date.now() - 90 * 86400000).slice(0, 10);
    items = data.vulnerabilities.filter(item => cvePattern.test(item.cveID) && item.dateAdded >= cutoff).map(item => ({
      title: item.vulnerabilityName, url: source.url + '?search=' + item.cveID, identity: item.cveID,
      cves: [item.cveID], published_at: item.dateAdded, vendor: item.vendorProject, product: item.product,
      description: item.shortDescription, action: item.requiredAction, status: 'confirmed exploitation',
      impact: item.knownRansomwareCampaignUse === 'Known' ? 'ransomware' : null,
    }));
  } else if (source.kind === 'ghsa') {
    items = data.filter(item => item.summary && item.html_url).map(item => ({
      title: item.summary, url: item.html_url, identity: item.ghsa_id, description: item.description,
      published_at: item.published_at, updated_at: item.updated_at, severity: item.severity,
      cves: item.cve_id ? [item.cve_id] : [],
    }));
  } else if (source.kind === 'routing') {
    const observation = data.data;
    if (!observation?.query_time || !Number.isInteger(observation.announced_space?.v4?.prefixes) || !Number.isInteger(observation.announced_space?.v6?.prefixes)) {
      throw new Error('Incomplete RIS data');
    }
    items = [{title: 'AS26077 routing snapshot', url: source.url, identity: observation.query_time,
      description: 'RIS observed ' + observation.announced_space.v4.prefixes + ' IPv4 and ' + observation.announced_space.v6.prefixes + ' IPv6 prefixes.',
      published_at: observation.query_time.endsWith('Z') ? observation.query_time : observation.query_time + 'Z',
      status: 'routing observation', asns: ['AS26077']}];
  } else {
    const status = data.data?.status;
    if (!['valid', 'invalid_asn', 'invalid_length', 'unknown'].includes(status)) throw new Error('Incomplete RPKI data');
    items = [{title: 'AS26077 RPKI validation for ' + samplePrefix + ' · ' + status, url: source.url,
      identity: samplePrefix, description: 'RIPE NCC validation status: ' + status,
      status: 'routing observation', asns: ['AS26077']}];
  }
  return {items, ...validators};
}

function canonical(value) {
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid publication link');
  url.hostname = url.hostname.replace(/^www\./, '');
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) if (/^(?:utm_|fbclid$|gclid$|mc_cid$|mc_eid$)/i.test(key)) url.searchParams.delete(key);
  url.searchParams.sort();
  return url.href;
}
function contains(text, token) {
  const safe = token.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp('(?:^|[^\\w])' + safe + '(?:$|[^\\w])').test(text.toLowerCase());
}

function normalize(source, item) {
  const title = clean(item.title);
  const description = clean(item.description);
  const text = title + ' ' + description;
  const cves = [...new Set([...(item.cves || []), ...(text.toUpperCase().match(/\bCVE-\d{4}-\d{4,19}\b/g) || [])].filter(cve => cvePattern.test(cve)))];
  const asns = [...new Set([...(item.asns || []), ...(text.toUpperCase().match(/\bAS\d{1,10}\b/g) || [])])];
  let status = item.status;
  if (!status) {
    if (['Community', 'Custom'].includes(source.group) || ['oss', 'fulldisclosure'].includes(source.id)) status = 'unverified claim';
    else if (/\b(?:observed|detected|blocked) (?:attempted exploitation|exploitation attempts)\b/i.test(text)) status = 'reported exploitation attempts';
    else if (/\b(?:published|released) (?:a )?(?:proof.of.concept|poc)\b/i.test(text)) status = 'reported public PoC';
    else if (['Advisories', 'Government'].includes(source.group)) status = cves.length ? 'disclosed vulnerability' : 'published advisory';
    else status = 'publisher report';
  }
  return {title, description, url: item.url, source: source.id, publisher: source.name, origin: source.origin,
    group: source.group, published_at: iso(item.published_at), updated_at: iso(item.updated_at), status,
    confidence: status === 'confirmed exploitation' ? 'high' : status === 'unverified claim' ? 'low' : 'moderate',
    severity: Object.hasOwn(severity, item.severity) ? item.severity : 'unknown',
    vendor: item.vendor ?? null, product: item.product ?? null, cves, asns,
    regions: Object.entries(COUNTRIES).filter(([, terms]) => terms.some(term => contains(text, term))).map(([key]) => key),
    iocs: [...text.matchAll(/\b(?:SHA-?256|IOC)\s*[:=]\s*([a-f0-9]{64})\b/gi)].map(match => match[1]),
    impact: item.impact ?? null, action: clean(item.action) || (cves.length ? 'Check affected versions and the linked remediation.' : null)};
}

function matches(report, config) {
  const custom = config.custom_feeds.map(feed => 'custom:' + feed.url);
  if (report.group === 'Custom' && !custom.includes(report.source)) return false;
  if (config.sources.length && !config.sources.includes(report.source) && !custom.includes(report.source)) return false;
  const text = [report.title, report.description, report.vendor, report.product, report.publisher, report.impact, ...report.cves, ...report.asns].filter(Boolean).join(' ');
  if (config.exclusions.some(term => contains(text, term))) return false;
  if ([config.keywords, config.vendors, config.products].some(values => values.length && !values.some(term => contains(text, term)))) return false;
  const any = (values, haystack, transform) => !values.length || values.some(value => haystack.includes(transform(value)));
  return any(config.cves, report.cves, value => value.toUpperCase()) &&
    any(config.asns, report.asns, value => 'AS' + value.toUpperCase().replace(/^AS/, '')) &&
    (!config.regions.length || config.regions.some(term => report.regions.some(code =>
      code === term.toUpperCase() || COUNTRIES[code]?.some(country => contains(term, country))))) &&
    severity[report.severity] >= severity[config.severity];
}

function deduplicate(reports) {
  const unique = [], keys = new Map();
  for (const item of reports) {
    const url = item.status === 'routing observation' ? item.id : canonical(item.url);
    const scrub = value => value.toLowerCase().replace(/[^\w]+/g, ' ').trim();
    const text = item.title.length >= 40 && item.description.length >= 80 ?
      scrub(item.title) + '|' + scrub(item.description).slice(0, 100) : null;
    let representative = keys.get(url) || keys.get(text);
    if (!representative) {
      representative = {...item, reprints: []};
      unique.push(representative);
    } else {
      representative.reprints.push({publisher: item.publisher, id: item.id, url: item.url, source: item.source});
    }
    keys.set(url, representative);
    if (text) keys.set(text, representative);
  }
  return unique;
}

function correlate(items) {
  const groups = new Map();
  for (const item of items) for (const id of item.cves) {
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(item);
  }
  return [...groups].map(([id, evidence]) => {
    const recent = latest(Date.now() - 7 * 86400000);
    const emergency = evidence.some(item => item.status === 'confirmed exploitation' && item.published_at > recent &&
      (item.impact === 'ransomware' || severity[item.severity] >= 3));
    return {id, emergency, reason: emergency ? 'Recent confirmed exploitation with ransomware or high-severity evidence.' : null,
      confidence: evidence.some(item => item.confidence === 'high') ? 'high' : evidence.some(item => item.confidence === 'moderate') ? 'moderate' : 'low',
      statuses: [...new Set(evidence.map(item => item.status))], publisher_origins: [...new Set(evidence.map(item => item.origin))],
      first_seen: evidence.at(-1).first_seen, updated_at: evidence[0].collected_at, reports: evidence.slice(0, 20)};
  }).sort((a, b) => Number(b.emergency) - Number(a.emergency) || b.updated_at.localeCompare(a.updated_at));
}

export class FusionStore extends DurableObject {
  constructor(context, env) {
    super(context, env);
    this.sql = context.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS dashboards (id TEXT PRIMARY KEY, position INTEGER NOT NULL, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS source_health (id TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS reports (id TEXT PRIMARY KEY, first_seen TEXT NOT NULL, previous TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY, report_id TEXT NOT NULL, recorded TEXT NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS history_time ON history(recorded, report_id);
      CREATE TABLE IF NOT EXISTS incident_event (cve TEXT NOT NULL, event INTEGER NOT NULL, PRIMARY KEY(cve, event));`);
  }

  dashboards() {
    return [
      ...PRESETS.map(([id, label, keywords]) => preset(id, label, keywords)),
      ...this.sql.exec('SELECT id, body FROM dashboards ORDER BY position, id').toArray()
        .map(row => ({id: row.id, preset: false, ...JSON.parse(row.body)})),
    ];
  }
  sources() {
    return [...standard, ...customSources(this.dashboards()).values()];
  }
  health() {
    return new Map(this.sql.exec('SELECT * FROM source_health').toArray().map(row => [row.id, JSON.parse(row.body)]));
  }
  async enqueue() {
    if (await this.ctx.storage.getAlarm() === null) await this.ctx.storage.setAlarm(Date.now() + 1000);
  }
  async alarm() {
    const health = this.health();
    const sources = this.sources().filter(item => item.kind !== 'reference' && !(health.get(item.id)?.next > Date.now()));
    if (!sources.length) return;
    if (sources.length > 6) await this.ctx.storage.setAlarm(Date.now() + 20_000);
    await Promise.all(sources.slice(0, 6).map(async item => {
      const previous = health.get(item.id) || {};
      const started = Date.now();
      try {
        const {items, ...validators} = await upstream(item, previous);
        this.save(item, items, {...validators, status: 'healthy', last_success: latest(started), failures: 0,
          last_attempt: latest(started), next: started + item.interval * 1000}, started);
      } catch (failure) {
        const failures = (previous.failures || 0) + 1;
        const fallback = Math.min(43200, item.interval * 2 ** Math.min(6, failures));
        const healthState = {...previous, status: previous.last_success ? 'stale' : 'unavailable',
          error: /^HTTP \d{3}$/.test(failure.message) ? failure.message : failure.name,
          failures, last_attempt: latest(started), next: started + 1000 * dateRetry(failure.retry, fallback)};
        this.save(item, [], healthState, started);
      }
    }));
  }
  save(source, items, health, date) {
    const stamp = latest(date);
    this.ctx.storage.transactionSync(() => {
      for (const item of items) {
        if (!item.url || !item.title) continue;
        const publicUrl = canonical(item.url);
        const id = source.id + '|' + (item.identity || publicUrl);
        const record = normalize(source, item);
        const signature = JSON.stringify(record);
        const [prior] = this.sql.exec('SELECT first_seen, previous FROM reports WHERE id=?', id);
        if (prior?.previous === signature) continue;
        const firstSeen = prior?.first_seen || stamp;
        this.sql.exec(`INSERT INTO reports VALUES(?, ?, ?) ON CONFLICT(id)
          DO UPDATE SET previous=excluded.previous`, id, firstSeen, signature);
        const [event] = this.sql.exec('INSERT INTO history(report_id, recorded, kind, body) VALUES(?, ?, ?, ?) RETURNING id',
          id, stamp, prior ? 'updated' : 'new', JSON.stringify({...record, id, first_seen: firstSeen, collected_at: stamp}));
        for (const cve of record.cves) this.sql.exec('INSERT INTO incident_event VALUES(?, ?)', cve, event.id);
      }
      this.sql.exec('INSERT OR REPLACE INTO source_health VALUES(?, ?)', source.id, JSON.stringify(health));
    });
  }
  intelligence(config, window) {
    const through = latest(Date.now());
    const since = latest(Date.now() - windows[window] * 1000);
    const changes = this.sql.exec(`SELECT history.kind, history.body FROM history JOIN (
      SELECT MAX(id) AS id FROM history WHERE recorded > ? GROUP BY report_id
    ) changes ON changes.id = history.id ORDER BY recorded DESC, history.id DESC LIMIT 30001`, since).toArray();
    const viewConfig = config.id === 'overview'
      ? {...config, custom_feeds: this.sources().filter(item => item.kind === 'custom').map(item => ({url: item.url}))}
      : config;
    const records = changes.slice(0, 30000).map(row => ({...JSON.parse(row.body), change: row.kind})).filter(record =>
      matches(record, viewConfig) && (window === 'recent' || record.change !== 'new' || !record.published_at || record.published_at > since));
    if (window === 'recent') {
      const order = item => item.updated_at || item.published_at || item.collected_at;
      records.sort((a, b) => order(b).localeCompare(order(a)));
    }
    const unique = deduplicate(records);
    const incidents = correlate(unique);
    const trend = {}, regions = {};
    for (const item of unique) {
      const day = item.collected_at.slice(0, 10);
      trend[day] = (trend[day] || 0) + 1;
      for (const region of item.regions) regions[region] = (regions[region] || 0) + 1;
    }
    const [first] = this.sql.exec('SELECT MIN(recorded) AS at FROM history');
    return {window, since, through, dashboard: config.id, unique_reports: unique.length,
      updates: unique.filter(item => item.change === 'updated').length,
      unverified: unique.filter(item => item.status === 'unverified claim').length,
      first_collection: first.at, truncated: changes.length > 30000,
      items: unique.slice(0, 150), incidents: incidents.slice(0, 100), emergencies: incidents.filter(item => item.emergency).slice(0, 30),
      trend: Object.fromEntries(Object.entries(trend).sort()), regions};
  }
  async fetch(request) {
    const url = new URL(request.url);
    const route = url.pathname.slice(prefix.length);
    const method = request.method;
    const access = request.headers.get('X-Internal-Fusion-Role');
    if (!['reader', 'editor'].includes(access)) return error('Invalid internal request', 403);
    if (method !== 'GET' && access !== 'editor') return error('Editor access required', 403);
    const dashboards = this.dashboards();
    if (route === 'dashboards' && method === 'GET') {
      return json({dashboards, widgets: WIDGETS, can_edit: access === 'editor'});
    }
    if (route === 'source-health' && method === 'GET') {
      const health = this.health();
      return json({sources: this.sources().map(({kind, ...item}) => {
        const {etag, modified, next, ...status} = health.get(item.id) || {};
        if (status.status === 'healthy' && Date.now() - Date.parse(status.last_success) > item.interval * 3000) status.status = 'stale';
        return {...item, status: kind === 'reference' ? 'reference' : 'pending', ...status, next_check: next ? latest(next) : null};
      })});
    }
    if (method === 'GET' && route.startsWith('incidents/')) {
      const cve = route.slice('incidents/'.length).toUpperCase();
      if (!cvePattern.test(cve)) return error('Expected a CVE ID.');
      const limit = Math.max(1, Math.min(200, parseInt(url.searchParams.get('limit'), 10) || 75));
      const before = parseInt(url.searchParams.get('before'), 10) || Number.MAX_SAFE_INTEGER;
      const rows = this.sql.exec(`SELECT history.id, history.recorded, history.kind, history.body FROM incident_event
        JOIN history ON incident_event.event=history.id WHERE cve=? AND event < ? ORDER BY event DESC LIMIT ?`, cve, before, limit + 1).toArray();
      return json({id: cve, history: rows.slice(0, limit).map(({body, ...entry}) => ({...entry, data: JSON.parse(body)})),
        next_before: rows.length > limit ? rows[limit - 1].id : null});
    }
    if (method === 'GET' && ['intelligence', 'deltas', 'report.pdf'].includes(route)) {
      const window = url.searchParams.get('window') || '24h';
      if (!Object.hasOwn(windows, window) || route === 'deltas' && window === 'recent') return error('Unsupported report window.');
      const id = url.searchParams.get('dashboard') || 'overview';
      const config = dashboards.find(item => item.id === id);
      if (!config) return error('Dashboard unavailable', 404);
      const data = this.intelligence(config, window);
      if (route !== 'report.pdf') return json(data);
      return new Response(reportPdf(config.name, data), {headers: {...headers, 'Content-Type': 'application/pdf',
        'Content-Disposition': 'attachment; filename="intel-fusion.pdf"'}});
    }
    try {
      if (route === 'dashboards/order' && method === 'PUT') {
        const {ids} = JSON.parse(await limitedFeedText(request, 12000));
        const existing = new Set(this.sql.exec('SELECT id FROM dashboards').toArray().map(row => row.id));
        if (!Array.isArray(ids) || new Set(ids).size !== existing.size || ids.length !== existing.size || !ids.every(id => existing.has(id))) {
          return error('Dashboard list changed. Refresh and retry.', 409);
        }
        this.ctx.storage.transactionSync(() => ids.forEach((id, index) => this.sql.exec('UPDATE dashboards SET position=? WHERE id=?', index, id)));
        return json({ids});
      }
      if (route === 'dashboards' && method === 'POST' || route.startsWith('dashboards/') && ['PUT','DELETE'].includes(method)) {
        const id = method === 'POST' ? crypto.randomUUID() : route.slice('dashboards/'.length);
        if (method !== 'POST' && !dashboards.some(item => item.id === id && !item.preset)) return error('Custom dashboard unavailable', 404);
        if (method === 'DELETE') {
          this.sql.exec('DELETE FROM dashboards WHERE id=?', id);
          return new Response(null, {status: 204, headers});
        }
        const value = await requestConfig(request);
        if (method === 'POST' && dashboards.filter(item => !item.preset).length >= 80) return error('Custom dashboard limit reached', 409);
        if (customSources([...dashboards.filter(item => item.id !== id), value]).size > 24) return error('Custom feed limit reached', 409);
        if (method === 'POST') this.sql.exec('INSERT INTO dashboards SELECT ?, COALESCE(MAX(position), 0)+1, ? FROM dashboards', id, JSON.stringify(value));
        else this.sql.exec('UPDATE dashboards SET body=? WHERE id=?', JSON.stringify(value), id);
        return json({id, preset: false, ...value}, method === 'POST' ? 201 : 200);
      }
    } catch {
      return error('Invalid dashboard configuration.');
    }
    return error('Route not found.', 404);
  }
}
