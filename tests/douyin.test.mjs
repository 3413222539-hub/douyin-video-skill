import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseShares, inspectPage, resolveOne, localFile } from '../plugins/tingzhen/skills/douyin-video/scripts/douyin.mjs';
import { interval } from '../plugins/tingzhen/skills/douyin-video/scripts/browser.mjs';

const id = '7001234567890123456';
const url = 'https://www.douyin.com/video/' + id;
const short = 'https://v.douyin.com/Fake-id_628/';
const item = parseShares(url)[0];
const sample = fileURLToPath(new URL('../示例/A.mp4', import.meta.url));
const page = '<title>样片</title><meta property="og:video" content="https://www.douyinvod.com/sample.mp4?sample=1">';
const htmlOnly = async () => new Response('<title>样片</title>');

function testOutput(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tingzhen-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('share text, deduplication and search page with a long modal_id', () => {
  const search = 'https://www.douyin.com/jingxuan/search/demo?modal_id=' + id + '&type=video';
  const items = parseShares('复制打开抖音 ' + short + '?extra=0，' + url + ' ' + search);
  assert.deepEqual(items.map(s => s.url), [short, url]);
  assert.equal(items[1].id, id);
  assert.equal(parseShares(search)[0].url, url);
});

test('mobile URLs, notes and unrelated hosts', async () => {
  assert.equal(parseShares('https://jingxuan.douyin.com/m/video/' + id)[0].url, url);
  assert.equal(parseShares('https://www.iesdouyin.com/share/video/' + id + '/')[0].url, url);
  assert.deepEqual(parseShares('https://example.org/video/' + id), []);
  const note = parseShares('https://www.douyin.com/note/' + id)[0];
  const result = await resolveOne(note, { request: assert.fail, browser: assert.fail });
  assert.equal(result.status, 'photo_post');
});

test('short link redirects to an exact copy of the synthetic MP4', async t => {
  const out = testOutput(t);
  const data = readFileSync(sample);
  const request = async u => {
    if (u.href === short) return new Response(null, { status: 302, headers: { location: url } });
    if (u.href === url) return new Response(page);
    return new Response(data, { headers: { 'content-type': 'video/mp4' } });
  };
  const r = await resolveOne(parseShares(short)[0], { request, out, browser: false });
  assert.equal(r.status, 'ready');
  assert.equal(r.via, 'direct');
  assert.equal(r.id, id);
  assert.equal(localFile(r.path).status, 'ready');
  assert.deepEqual(readFileSync(r.path), data);
  assert.ok(!JSON.stringify(r).includes('sample=1'));
});

test('embedded metadata is matched by exact video ID', () => {
  const html = '<script>window._ROUTER_DATA = {"data":[{"aweme_id":7001234567890123457,"desc":"另一条"},{"aweme_id":' +
    id + ',"desc":"样片","author":{"nickname":"作者"},"video":{"duration":5000}}]};</script>';
  const details = inspectPage(html, url, id);
  assert.equal(details.title, '样片');
  assert.equal(details.author, '作者');
  assert.equal(details.seconds, 5);
});

test('metadata query reads no media', async () => {
  let calls = 0;
  const request = async () => { calls++; return new Response(page); };
  const r = await resolveOne(item, { request, info: true, browser: false });
  assert.equal(calls, 1);
  assert.equal(r.status, 'metadata_only');
  assert.equal(r.path, undefined);
});

test('access restrictions stop processing before player launch', async () => {
  const restricted = page + '<script type="application/json">{"aweme_id":"' + id +
    '","video_control":{"allow_download":false}}</script>';
  for (const request of [async () => new Response(restricted), async () => new Response('', { status: 403 })]) {
    const r = await resolveOne(item, { request, browser: assert.fail });
    assert.equal(r.status, 'needs_file');
    assert.equal(r.reason, 'access_or_download_restricted');
  }
});

test('title alone and invalid media do not yield a usable file', async t => {
  const out = testOutput(t);
  const request = async u => u.href === url ? new Response(page) : new Response('html'.repeat(500));
  for (const mock of [htmlOnly, request]) {
    const r = await resolveOne(item, { request: mock, browser: false, out });
    assert.equal(r.status, 'needs_file');
    assert.equal(r.path, undefined);
  }
  assert.deepEqual(readdirSync(out), []);
});

test('public player fallback keeps the selected time range and video ID', async () => {
  const browser = async (workId, opts) => {
    assert.equal(workId, id);
    assert.deepEqual(opts.window, [1, 3]);
    return { path: sample, startSeconds: 1, endSeconds: 3 };
  };
  const r = await resolveOne(item, { request: htmlOnly, browser, window: interval('1:3') });
  assert.equal(r.via, 'browser');
  assert.equal(r.status, 'ready');
  assert.equal(r.startSeconds, 1);
  assert.equal(r.endSeconds, 3);
});

test('switching players and missing dependencies yield no video', async () => {
  for (const error of ['player_changed', 'playwright_missing']) {
    const r = await resolveOne(item, { request: htmlOnly, browser: async () => ({ error }) });
    assert.equal(r.status, 'needs_file');
    assert.equal(r.reason, error);
    assert.equal(r.path, undefined);
  }
});

test('player bounds and decimal seconds', () => {
  for (const s of ['5:2', '-1:3', '0:601', '0:Infinity', '0:0.1']) assert.equal(interval(s), null);
  assert.deepEqual(interval('1.25:601.25'), [1.25, 601.25]);
});
