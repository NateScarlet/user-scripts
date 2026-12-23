// ==UserScript==
// @name     B站用户屏蔽
// @namespace https://github.com/NateScarlet/Scripts/tree/master/user-script
// @description 隐藏不感兴趣的内容，支持用户、首页频道推广和广告。
// @grant    GM.getValue
// @grant    GM.setValue
// @grant    GM.deleteValue
// @include	 https://search.bilibili.com/*
// @include	 https://space.bilibili.com/*
// @include	 https://www.bilibili.com/*
// @include	 https://live.bilibili.com/*
// @include	 https://t.bilibili.com/*
// @include	 https://message.bilibili.com/*
// @run-at   document-start
// ==/UserScript==

// spell-checker: word bili bilibili upname datetime

import { debounce } from 'es-toolkit';
import waitUntil from '@/utils/waitUntil';
import type Component from './components/Component';
import SettingsDrawer from './components/SettingsDrawer';
import FullHeaderButton from './components/FullHeaderButton';
import migrate from './models/migrate';
import parseUserURL from './utils/parseUserURL';
import UserBlockButton from './components/UserBlockButton';
import parseVideoURL from './utils/parseVideoURL';
import VideoDetailPatch from './components/VideoDetailPatch';
import SSRVideoRankPatch from './components/SSRVideoRankPatch';
import VueVideoRankPatch from './components/VueVideoRankPatch';
import VideoListPatch from './components/VideoListPatch';
import AdblockTipPatch from './components/AdblockTipPatch';
import HomePageFloorCardPatch from './components/HomePageFloorCardPatch';
import Context from './Context';
import MiniHeaderButton from './components/MiniHeaderButton';
import PlaylistPatch from './components/PlaylistPatch';
import LiveRoomPatch from './components/LiveRoomListPatch';
import LiveHeaderButton from './components/LiveHeaderButton';
import NavSearchSuggestionPatch from './components/NavSearchSuggestionPatch';
import FullHeaderButton2609 from './components/FullHeaderButton2609';
import LotteryResultPatch from './components/LotteryResultPatch';

export {};

async function createApp(): Promise<Component> {
  const rawURL = window.location.href;
  const settings = new SettingsDrawer();
  const navSuggestion = new NavSearchSuggestionPatch();
  const components: Component[] = [
    settings,
    navSuggestion,
    // 动态列表在多个域名下出现（动态页、空间动态页等），对所有页面生效
    new LotteryResultPatch(),
  ];
  const user = parseUserURL(rawURL);
  const url = new URL(rawURL);

  let headerButton: Component | undefined;
  await waitUntil({
    ready: () => {
      if (
        (document.querySelector('.right-entry__main')?.childElementCount ??
          0) >= 2
      ) {
        headerButton = new FullHeaderButton2609(settings);
        return true;
      } else if (
        (document.querySelector('.right-entry')?.childElementCount ?? 0) >= 2
      ) {
        headerButton = new FullHeaderButton(settings);
        return true;
      }
      if (
        (document.querySelector('.nav-user-center .user-con:nth-child(2)')
          ?.childElementCount ?? 0) >= 2
      ) {
        headerButton = new MiniHeaderButton(settings);
        return true;
      }
      if (document.querySelector('.link-navbar .right-part')) {
        headerButton = new LiveHeaderButton(settings);
        return true;
      }
      navSuggestion.render(); // 尽量早应用
      return false;
    },
  });
  if (headerButton) {
    components.push(headerButton);
  }

  const data = {
    query: '',
  };
  if (url.host === 'search.bilibili.com') {
    data.query = url.searchParams.get('keyword') ?? '';
  }
  const ctx = new Context(data);

  if (user) {
    components.push(new UserBlockButton(user));
  } else if (parseVideoURL(rawURL)) {
    components.push(new VideoDetailPatch(ctx));
  } else if (
    url.host === 'www.bilibili.com' &&
    url.pathname.startsWith('/v/popular/rank/all')
  ) {
    components.push(new SSRVideoRankPatch());
  } else if (
    url.host === 'www.bilibili.com' &&
    url.pathname.startsWith('/v/popular/')
  ) {
    components.push(new VueVideoRankPatch());
  } else if (
    url.host === 'www.bilibili.com' &&
    url.pathname.startsWith('/list/')
  ) {
    components.push(new PlaylistPatch(ctx));
  } else if (url.host === 'live.bilibili.com') {
    components.push(new LiveRoomPatch(ctx), new VideoListPatch(ctx));
  } else {
    components.push(new VideoListPatch(ctx));
  }

  if (url.host === 'www.bilibili.com' && url.pathname === '/') {
    components.push(new AdblockTipPatch(), new HomePageFloorCardPatch());
  }

  return {
    render: () =>
      components.forEach((i) => {
        try {
          i.render();
        } catch (err) {
          console.error('failed to render', i.constructor.name, err);
        }
      }),
  };
}

function routeKey() {
  const { host, pathname, search } = window.location;
  if (host === 'search.bilibili.com') {
    const q = new URLSearchParams(search);
    return `search:${q.get('keyword') ?? ''}`;
  }
  return pathname;
}

async function main() {
  migrate().catch((err) => {
    console.error('migration failed', err);
  });

  let initialRouteKey = routeKey();
  let app = await createApp();

  const run = debounce(async () => {
    const currentRouteKey = routeKey();
    if (currentRouteKey !== initialRouteKey) {
      // route changed
      app = await createApp();
      initialRouteKey = currentRouteKey;
    }
    app.render();
  }, 100);

  const observer = new MutationObserver(run);
  observer.observe(document, {
    childList: true,
    subtree: true,
  });
  window.addEventListener('popstate', run);

  // Initial call
  run();
}
main();
