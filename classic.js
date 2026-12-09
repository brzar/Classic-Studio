// Apply the classic layout before Studio chooses its first report.
(() => {
  'use strict';

  if (window.top !== window || location.origin !== 'https://studio.youtube.com') return;

  const tabs = {
    overview: 'overview', content: 'reach_viewers', reach: 'reach_viewers',
    engagement: 'interest_viewers', audience: 'build_audience',
    revenue: 'earn_revenue', research: 'research'
  };
  const entryPath = location.pathname;
  let bookmark = /^\/(channel|video|playlist|artist|song)\/([^/]+)\/analytics\/hub_(\w+)(\/explore)?\/?$/.exec(entryPath);
  if (bookmark && !Object.hasOwn(tabs, bookmark[3])) bookmark = null;

  function restoreBookmark(flags) {
    if (location.pathname !== entryPath) {
      bookmark = null;
      return;
    }
    const [, entity, id, report, explore = ''] = bookmark;
    const artist = entity === 'artist' || entity === 'song';
    const hub = artist ? flags.WebFEAllStudioByChannel__enable_artist_analytics_hub_web
                       : flags.WebFEAllStudioByChannel__enable_analytics_hub_web;
    if (hub !== false && hub !== 'false') return;
    const tab = entity === 'channel' && report === 'content' ? 'content' : tabs[report];
    const reach = artist ? '/total_reach-all' : '';
    const path = '/' + entity + '/' + id + '/analytics/tab-' + tab + '/period-default' + reach + explore;
    bookmark = null;
    history.replaceState(history.state, '', path + location.search + location.hash);
  }

  function enabled(value) { return value === true || value === 'true'; }

  function turnOff(flags, name) {
    if (Object.getOwnPropertyDescriptor(flags, name)?.writable) flags[name] = false;
  }

  function classicFlags(flags) {
    if (!flags || typeof flags !== 'object') return flags;
    // Fixed property reads let V8 cache each lookup. Descriptor checks only run
    // for enabled switches. Missing keys stay missing and the object keeps its identity.
    if (enabled(flags.WebFEAllStudioByChannel__enable_analytics_hub_web))
      turnOff(flags, 'WebFEAllStudioByChannel__enable_analytics_hub_web');
    if (enabled(flags.WebFEAllStudioByChannel__enable_artist_analytics_hub_web))
      turnOff(flags, 'WebFEAllStudioByChannel__enable_artist_analytics_hub_web');
    if (enabled(flags.WebFEAllStudioByChannel__enable_playlist_analytics_hub_web))
      turnOff(flags, 'WebFEAllStudioByChannel__enable_playlist_analytics_hub_web');
    if (enabled(flags.WebFEAllStudioByChannel__enable_content_hub_web))
      turnOff(flags, 'WebFEAllStudioByChannel__enable_content_hub_web');
    if (enabled(flags.WebFEAllStudioByGaia__enable_web_content_hub))
      turnOff(flags, 'WebFEAllStudioByGaia__enable_web_content_hub');
    if (bookmark) restoreBookmark(flags);
    return flags;
  }

  // Studio can replace a whole config, or fill the existing flags object in place.
  // The other hooks do work only on assignment. Ordinary reads return the same value.
  const observed = new WeakMap();
  function observe(object, key, visit, onRead = false) {
    if (!object || typeof object !== 'object') return;
    let keys = observed.get(object);
    if (!keys) observed.set(object, keys = new Set());
    if (keys.has(key)) return;
    keys.add(key);
    const descriptor = Object.getOwnPropertyDescriptor(object, key);
    if (descriptor && (!descriptor.configurable || !descriptor.writable)) {
      visit(object[key]);
      return;
    }
    if (!descriptor && !Object.isExtensible(object)) return;
    let current = object[key];
    Object.defineProperty(object, key, {
      configurable: true,
      enumerable: descriptor?.enumerable ?? true,
      get: onRead ? () => visit(current) : () => current,
      set(value) { current = value; visit(value); }
    });
    visit(current);
  }
  function useClassicChannelLayout(channel) {
    const layout = channel?.features?.analyticsHubEligible;
    if (layout?.status !== 'CREATOR_FEATURE_STATUS_ENABLED' ||
        !Object.getOwnPropertyDescriptor(layout, 'status')?.writable) return false;
    layout.status = 'CREATOR_FEATURE_STATUS_DISABLED';
    return true;
  }

  // Studio now chooses the channel and video layouts from the prefetched
  // channel model. Register before its router consumes the same promise.
  function configureChannelPrefetch(entries) {
    if (!Array.isArray(entries)) return;
    for (const entry of entries) {
      if (entry?.key?.prefetch_type !== 'CreatorChannelData' || !(entry.data instanceof Promise)) continue;
      entry.data.then(useClassicChannelLayout, () => {});
    }
  }

  function configure(config) {
    observe(config, 'EXPERIMENT_FLAGS', classicFlags, true);
    observe(config, 'CHUNKED_PREFETCH_DATA', configureChannelPrefetch);
  }
  observe(window, 'ytcfg', api => observe(api, 'data_', configure));
  observe(window, 'yt', api => observe(api, 'config_', configure));

  // Classic Overview needs these channel settings before it can request a
  // report. Studio's channel cache shares pending lookups with the report.
  const entryChannel = /^\/channel\/(UC[\w-]{22})(?:\/analytics(?:\/|$)|\/?$)/.exec(entryPath)?.[1];
  function prepareOverview() {
    if (location.pathname.split('/')[2] !== entryChannel || window.ytcfg?.get?.('CHANNEL_ID') !== entryChannel) return;
    const app = document.querySelector('ytcp-app');
    if (!app?.entityCache || typeof app.channelFetcher?.getWithAutoFetch !== 'function') return;
    const mask = {
      channelId: true, title: true, metric: { all: true }, features: { all: true },
      permissions: { overallPermissions: true },
      settings: { studio: { all: true }, coreSettings: { featureCountry: true } }
    };
    app.channelFetcher.getWithAutoFetch(app.entityCache, entryChannel, { mask, syntheticFieldsGetters: [] });
  }

  if (entryChannel && window.customElements) {
    // Older Studio builds can omit the loader. Its normal navigation still
    // starts any lookup that could not be prepared here.
    const prepare = () => customElements.whenDefined('ytcp-app').then(prepareOverview).catch(() => {});
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', prepare, { once: true });
    else prepare();
  }

  // Studio leaves the report hidden until the outgoing page's fade completes.
  // Finish that transition through its own onfinish handler.
  window.navigation?.addEventListener('navigate', event => {
    if (!event.destination.sameDocument || location.pathname.split('/')[3] === 'analytics') return;
    const target = /^\/(channel|video)\/[^/]+\/analytics(?:\/|$)/.exec(new URL(event.destination.url).pathname);
    if (!target) return;
    const app = document.querySelector('ytcp-app');
    if (typeof app?.getPageAnimatableComponent !== 'function') return;
    const nextPage = target[1] + '.analytics';
    const deadline = performance.now() + 600;
    function finishOutgoingFade() {
      if (event.signal.aborted) return;
      if (app.nextPage === nextPage) {
        const outgoing = app.getPageAnimatableComponent(app.currentPage);
        const fade = outgoing?.getAnimations?.().find(animation =>
          animation.effect?.target === outgoing && typeof animation.onfinish === 'function' &&
          animation.playState !== 'finished' && typeof animation.finish === 'function');
        if (fade) { fade.finish(); return; }
      }
      if (app.currentPage !== nextPage && performance.now() < deadline) requestAnimationFrame(finishOutgoingFade);
    }
    requestAnimationFrame(finishOutgoingFade);
  });

  // Subsequent navigations consult a freshly loaded channel model. Apply the
  // same presentation choice when Studio reads its own channel lookup result.
  const xhr = window.XMLHttpRequest?.prototype;
  if (!xhr) return;
  const channelLookup = /^https:\/\/studio\.youtube\.com\/youtubei\/v1\/creator\/get_creator_channels(?:\?|$)/;
  for (const key of ['response', 'responseText']) {
    const descriptor = Object.getOwnPropertyDescriptor(xhr, key);
    if (!descriptor?.configurable || !descriptor.get) continue;
    Object.defineProperty(xhr, key, {
      ...descriptor,
      get() {
        const value = descriptor.get.call(this);
        if (this.readyState !== 4 || !channelLookup.test(this.responseURL)) return value;
        if (this.responseType === 'json') {
          if (Array.isArray(value?.channels)) value.channels.forEach(useClassicChannelLayout);
          return value;
        }
        if (typeof value !== 'string' || !value.includes('"analyticsHubEligible"')) return value;
        // Change just the layout field in the wire text, preserving Studio's
        // original formatting, numeric precision, and any anti-XSSI prefix.
        return value.replace(/("analyticsHubEligible"\s*:\s*\{\s*"status"\s*:\s*)"CREATOR_FEATURE_STATUS_ENABLED"/g,
          '$1"CREATOR_FEATURE_STATUS_DISABLED"');
      }
    });
  }
})();
