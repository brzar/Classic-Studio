'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const source = readFileSync(join(__dirname, '..', 'classic.js'), 'utf8');
const analytics = 'WebFEAllStudioByChannel__enable_analytics_hub_web';
const content = 'WebFEAllStudioByGaia__enable_web_content_hub';
const origin = 'https://studio.youtube.com';

function openPage(url, inFrame = false, globals = {}) {
  const context = vm.createContext({ location: new URL(url), ...globals });
  context.window = context;
  context.top = inFrame ? {} : context.window;
  context.history = {
    state: { previous: 1 },
    replaceState(state, _, next) {
      assert.equal(state, this.state);
      context.location = new URL(next, context.location);
    }
  };
  vm.runInContext(source, context);
  return context;
}

test('restores a channel Content bookmark and preserves its query and fragment', () => {
  const page = openPage(origin + '/channel/example/analytics/hub_content/explore?filter=a%2Fb#chart');
  page.ytcfg = { data_: { EXPERIMENT_FLAGS: { [analytics]: true } } };
  assert.equal(page.location.href, origin + '/channel/example/analytics/tab-content/period-default/explore?filter=a%2Fb#chart');
});

test('works with late writes, replacement configs and references kept by Studio', () => {
  const page = openPage(origin + '/channel/example');
  const flags = { unrelated: 'keep' };
  page.yt = { config_: { EXPERIMENT_FLAGS: flags } };
  flags[content] = 'true';
  assert.equal(page.yt.config_.EXPERIMENT_FLAGS, flags);
  assert.deepEqual(flags, { unrelated: 'keep', [content]: false });
  flags[content] = true;
  assert.equal(page.yt.config_.EXPERIMENT_FLAGS[content], false);
  page.yt.config_ = { EXPERIMENT_FLAGS: { [analytics]: true } };
  assert.equal(page.yt.config_.EXPERIMENT_FLAGS[analytics], false);
});

test('leaves unknown, frozen and absent settings alone', () => {
  for (const flags of [{ unrelated: true }, Object.freeze({ [analytics]: true })]) {
    const url = origin + '/channel/example/analytics/hub_overview';
    const page = openPage(url);
    const keys = Object.keys(flags);
    page.ytcfg = { data_: { EXPERIMENT_FLAGS: flags } };
    assert.equal(page.location.href, url);
    assert.deepEqual(Object.keys(page.ytcfg.data_.EXPERIMENT_FLAGS), keys);
  }
  const url = origin + '/channel/example/analytics/hub_future';
  const page = openPage(url);
  page.ytcfg = { data_: { EXPERIMENT_FLAGS: { [analytics]: true } } };
  assert.equal(page.location.href, url);
});

test('stays out of other sites and embedded frames', () => {
  for (const [url, frame] of [['https://www.youtube.com/', false], [origin, true]]) {
    const page = openPage(url, frame);
    page.ytcfg = { data_: { EXPERIMENT_FLAGS: { [analytics]: true } } };
    assert.equal(page.ytcfg.data_.EXPERIMENT_FLAGS[analytics], true);
  }
});

const feature = 'analyticsHubEligible';
const enabled = 'CREATOR_FEATURE_STATUS_ENABLED';
const disabled = 'CREATOR_FEATURE_STATUS_DISABLED';
const channelData = () => ({ features: { [feature]: { status: enabled }, other: { status: enabled } } });

test('selects classic layout before the router consumes a channel prefetch', async () => {
  const page = openPage(origin, false, { Promise });
  page.ytcfg = { data_: {} };
  const channel = channelData();
  const unrelated = channelData();
  let resolve;
  const data = new Promise(done => { resolve = done; });
  page.ytcfg.data_.CHUNKED_PREFETCH_DATA = [
    { key: { prefetch_type: 'CreatorVideoData' }, data: Promise.resolve(unrelated) },
    { key: { prefetch_type: 'CreatorChannelData' }, data }
  ];
  const router = data.then(model => model.features[feature].status);
  resolve(channel);
  assert.equal(await router, disabled);
  assert.equal(channel.features.other.status, enabled);
  assert.equal(unrelated.features[feature].status, enabled);
});

test('applies the same layout after Studio refreshes channel data', () => {
  class TestXHR {
    get response() { return this.payload; }
    get responseText() { return this.payload; }
  }
  openPage(origin, false, { XMLHttpRequest: TestXHR });
  const url = origin + '/youtubei/v1/creator/get_creator_channels';
  const xhr = new TestXHR();
  const original = JSON.stringify({ channels: [channelData(), channelData()] });
  Object.assign(xhr, { readyState: 4, responseType: '', responseURL: url + '?alt=json', payload: original });
  const expected = JSON.parse(original);
  for (const channel of expected.channels) channel.features[feature].status = disabled;
  for (const key of ['response', 'responseText']) assert.deepEqual(JSON.parse(xhr[key]), expected);
  xhr.readyState = 3;
  assert.equal(xhr.responseText, original);
  xhr.readyState = 4;
  for (const other of [url + '_other', url.replace('studio.youtube.com', 'example.com')]) {
    xhr.responseURL = other;
    assert.equal(xhr.response, original);
  }
  Object.assign(xhr, { responseURL: url, responseType: 'json', payload: JSON.parse(original) });
  assert.equal(xhr.response, xhr.payload);
  assert.deepEqual(xhr.response, expected);
});

test('prepares Overview only for the current channel in Studio’s own cache', async () => {
  const id = 'UC' + 'a'.repeat(22);
  for (const [path, active, navigated, count] of [
    ['/channel/' + id, id, false, 1],
    ['/channel/' + id + '/analytics/hub_overview', id, false, 1],
    ['/channel/' + id, 'another-channel', false, 0],
    ['/channel/' + id, id, true, 0],
    ['/channel/' + id + '/videos/upload', id, false, 0]
  ]) {
    const calls = [];
    const cache = {};
    let ready;
    const page = openPage(origin + path, false, {
      customElements: { whenDefined: () => Promise.resolve() },
      document: {
        readyState: 'loading',
        addEventListener(name, fn) { if (name === 'DOMContentLoaded') ready = fn; },
        querySelector() {
          return { entityCache: cache, channelFetcher: { getWithAutoFetch(...args) { calls.push(args); } } };
        }
      }
    });
    page.ytcfg = { get: key => key === 'CHANNEL_ID' ? active : undefined };
    if (navigated) page.location = new URL(origin + '/channel/another-channel');
    await ready?.();
    assert.equal(calls.length, count);
    if (count) {
      assert.equal(calls[0][0], cache);
      assert.equal(calls[0][1], active);
      assert.equal(calls[0][2].mask.settings.coreSettings.featureCountry, true);
    }
  }
});

test('finishes only the outgoing page transition into classic Analytics', () => {
  for (const [path, nextPage, aborted, expected] of [
    ['/channel/example/analytics/tab-overview/period-default', 'channel.analytics', false, 1],
    ['/channel/example/analytics/hub_overview', 'channel.analytics.hub', false, 0],
    ['/channel/example/analytics', 'channel.analytics', true, 0],
    ['/channel/example/videos/upload', 'channel.videos', false, 0]
  ]) {
    let navigate, frame, finished = 0;
    const outgoing = { getAnimations: () => [
      { effect: { target: {} }, onfinish() {}, finish() { assert.fail('unrelated animation'); } },
      { effect: { target: outgoing }, playState: 'running', onfinish() {}, finish() { finished++; } }
    ] };
    openPage(origin + '/channel/example', false, {
      URL, performance: { now: () => 1 },
      navigation: { addEventListener(_, fn) { navigate = fn; } },
      document: { querySelector: () => ({ currentPage: 'channel', nextPage, getPageAnimatableComponent: () => outgoing }) },
      requestAnimationFrame(fn) { frame = fn; }
    });
    navigate({ destination: { sameDocument: true, url: origin + path }, signal: { aborted } });
    frame?.();
    assert.equal(finished, expected);
  }
});
