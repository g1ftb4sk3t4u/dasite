import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import test from 'node:test';

const worker = (await readFile(new URL('../src/fusion.js', import.meta.url), 'utf8')).replace(/^import .*;$/gm, '');
const stub = 'const DurableObject = class {}; const publishers = []; const catalog = {PRESETS:[],WIDGETS:{},ADDITIONAL:[],COUNTRIES:{}};';
const {FusionStore, publicFeed} = await import('data:text/javascript;base64,' +
  Buffer.from(stub + worker + '\nexport {publicFeed};').toString('base64'));

test('accepts public G1ft feed paths and rejects Fusion paths and credential URLs', () => {
  assert.equal(publicFeed('https://g1ftb0x.com/feeds/network.rss'), 'https://g1ftb0x.com/feeds/network.rss');
  assert.equal(publicFeed('https://g1ftch4t.g1ft.chatgpt.site/api/rss'), 'https://g1ftch4t.g1ft.chatgpt.site/api/rss');
  assert.equal(publicFeed('https://example.org/public.xml'), 'https://example.org/public.xml');
  for (const url of ['https://g1ftb0x.com/intel3000/intel-fusion', 'https://g1ftb0x.com/intel3000/api/fusion/v1/feed.xml',
    'https://g1ftb0x.com/rss?api_token=example', 'https://127.0.0.1/feed.xml', 'https://another.workers.dev/feed.xml']) {
    assert.throws(() => publicFeed(url));
  }
});

test('Overview includes configured custom reports and recent collection preserves older published items', () => {
  const clock = Date.now();
  const here = new Date(clock - 300000).toISOString();
  const input = [
    {title: 'Older publisher headline', group: 'News', source: 'publisher', url: 'https://example.org/older', published_at: new Date(clock - 172800000).toISOString()},
    {title: 'New hosted feed headline', group: 'Custom', source: 'custom:https://g1ftb0x.com/feed.xml', url: 'https://g1ftb0x.com/story', published_at: here},
    {title: 'Deleted feed headline', group: 'Custom', source: 'custom:https://example.org/removed.xml', url: 'https://example.org/removed', published_at: here},
  ];
  const rows = input.map(item => ({kind: 'new', body: JSON.stringify({...item, description:'', collected_at:here,
    cves:[], asns:[], regions:[], severity:'unknown', status:'publisher report'})}));
  const config = {id:'overview', custom_feeds:[], sources:[], keywords:[], vendors:[], products:[], exclusions:[],
    cves:[], asns:[], regions:[], severity:'any'};
  const store = Object.create(FusionStore.prototype);
  store.sql = {exec(q) {return q.includes('MIN(recorded)') ? [{at:here}] : {toArray: () => rows};}};
  store.sources = () => [{kind:'custom', url:'https://g1ftb0x.com/feed.xml'}];
  assert.deepEqual(store.intelligence(config, 'recent').items.map(x => x.title),
    ['New hosted feed headline', 'Older publisher headline']);
  assert.deepEqual(store.intelligence(config, '24h').items.map(x => x.title), ['New hosted feed headline']);
  assert.deepEqual(store.intelligence({...config,id:'other'}, 'recent').items.map(x => x.title), ['Older publisher headline']);
});
