// ==UserScript==
// @name     X (Twitter) 推文捕获
// @namespace https://github.com/NateScarlet/user-scripts
// @description 在推文详情页自动把当前推文保存为自包含 HTML 文件
// @include  https://x.com/*
// @include  https://twitter.com/*
// @grant    unsafeWindow
// @run-at   document-start
// ==/UserScript==

import downloadFile from '@/utils/downloadFile';
import {
  TWEET_GRAPHQL_OPERATION_PATTERN,
  assembleCapturedVideo,
  collectMediaItems,
  findTweetResult,
  formatUTCDate,
  groupSlicedMedia,
  hasVideoSource,
  isEdgeContinuous,
  matchTweetId,
  meanAbsChannelDiff,
  normalizeVideoResourceURL,
  panoramaLayout,
  renderDocument,
  tweetCreatedAt,
  tweetIdOf,
  waitForVideoEntries,
} from './capture-lib';
import type {
  ImageEntry,
  MediaItem,
  PanoramaLayout,
  VideoEntry,
} from './capture-lib';

// #region 页面上下文访问

/**
 * Greasemonkey 4+ 始终在沙箱中运行脚本（@grant none 也不例外），
 * 沙箱的 XMLHttpRequest/fetch 与页面不是同一对象，必须经 unsafeWindow
 * 打到页面真实全局上。Tampermonkey/Violentmonkey 同样提供 unsafeWindow。
 */
const pageWindow = unsafeWindow as Window & typeof globalThis;

/**
 * Firefox（Greasemonkey）需要 exportFunction 才能把沙箱函数挂到页面对象上，
 * 其他管理器无此函数或不需要，直接原样返回。
 */
function exportToPage<T extends (...args: never[]) => unknown>(fn: T): T {
  const exportFn = (
    globalThis as { exportFunction?: (fn: unknown, target: object) => unknown }
  ).exportFunction;
  return exportFn === undefined ? fn : (exportFn(fn, pageWindow) as T);
}

// #endregion

// #region 日志

const LOG_PREFIX = '[X capture]';

/** 统一前缀日志，便于在控制台过滤排查 */
function captureLog(...args: unknown[]): void {
  console.log(LOG_PREFIX, ...args);
}

// #endregion

// #region 当前推文状态（URL 驱动）

const CAPTURE_TIMEOUT_MS = 10_000;
const HINT_AUTO_DISMISS_MS = 8_000;
const VIDEO_CAPTURE_POLL_MS = 250;

let currentTweetId: string | undefined;
/** 本次访问已捕获的推文 id：同一推文的多个响应（如 TweetDetail 与 TweetResultByRestId 同页双发）只落盘一次；URL 变化后重置 */
let capturedTweetId: string | undefined;
/** 捕获会话版本：URL 变化时递增，使尚未完成的捕获停止等待和落盘 */
let captureRun = 0;
let captureTimer: number | undefined;

/**
 * 挂钩在所有 x.com 页面安装并常驻（客户端路由不重载文档），
 * 仅在推文详情页上进入捕获等待状态，非推文详情页直接返回。
 */
function onURLChange(): void {
  const tweetId = matchTweetId(location.pathname);
  if (tweetId === currentTweetId) {
    return;
  }
  currentTweetId = tweetId;
  captureRun += 1;
  capturedTweetId = undefined;
  clearCaptureTimer();
  resetVideoResources();
  if (tweetId === undefined) {
    captureLog('离开推文详情页', location.pathname);
    return;
  }
  captureLog('进入推文详情页，等待捕获', tweetId, location.pathname);
  captureTimer = window.setTimeout(() => {
    captureTimer = undefined;
    showCaptureHint();
  }, CAPTURE_TIMEOUT_MS);
}

function clearCaptureTimer(): void {
  if (captureTimer !== undefined) {
    window.clearTimeout(captureTimer);
    captureTimer = undefined;
  }
}

// #endregion

// #region 页面视频资源（只复用页面已加载的响应与已缓冲的播放数据）

const videoResources: {
  playlists: Map<string, string>;
  media: Map<string, Uint8Array>;
  failures: Map<string, string>;
} = {
  playlists: new Map(),
  media: new Map(),
  failures: new Map(),
};
/** 当前推文视频的 URL 范围（amplify_video 目录或 tweet_video 文件），用于过滤无关视频请求 */
const videoScopes = new Set<string>();

function resetVideoResources(): void {
  videoResources.playlists.clear();
  videoResources.media.clear();
  videoResources.failures.clear();
  videoScopes.clear();
}

/**
 * 把视频资源 URL 归一化为可解析的 URL：origin+pathname，忽略查询串和片段。
 * 非空返回值保证可解析，后续可直接读取字段。
 */
function parseVideoResourceURL(url: string): URL | undefined {
  const key = normalizeVideoResourceURL(url);
  return key === undefined ? undefined : new URL(key);
}

function isVideoTwimgURL(url: string): boolean {
  return parseVideoResourceURL(url)?.hostname === 'video.twimg.com';
}

function videoCaptureScope(url: string): string | undefined {
  const parsed = parseVideoResourceURL(url);
  if (parsed === undefined || parsed.hostname !== 'video.twimg.com') {
    return undefined;
  }
  const segments = parsed.pathname.split('/').filter(Boolean);
  if (segments[0] === 'amplify_video' && segments[1] !== undefined) {
    return `${parsed.origin}/amplify_video/${segments[1]}/`;
  }
  return `${parsed.origin}${parsed.pathname}`;
}

function armVideoScopes(mediaItems: MediaItem[]): void {
  videoScopes.clear();
  for (const media of mediaItems) {
    for (const url of [media.videoUrl, media.hlsUrl]) {
      if (url === undefined) {
        continue;
      }
      const scope = videoCaptureScope(url);
      if (scope !== undefined) {
        videoScopes.add(scope);
      }
    }
  }
}

function isScopedVideoKey(key: string): boolean {
  for (const scope of videoScopes) {
    if (scope.endsWith('/') ? key.startsWith(scope) : key === scope) {
      return true;
    }
  }
  return false;
}

function isScopedVideoURL(url: string): boolean {
  const parsed = parseVideoResourceURL(url);
  if (parsed === undefined || parsed.hostname !== 'video.twimg.com') {
    return false;
  }
  return isScopedVideoKey(`${parsed.origin}${parsed.pathname}`);
}

// #endregion

// #region 网络挂钩（复用页面自身请求，不自行构造请求）

/**
 * 读取 XHR 响应正文。responseType 非 ""/"text" 时按规范读 responseText 会抛
 * InvalidStateError，此时改从 response 取（json 直接序列化，其余类型放弃，
 * 不阻塞页面请求本身）。
 */
function readXHRBody(xhr: XMLHttpRequest): string | undefined {
  if (xhr.responseType === '' || xhr.responseType === 'text') {
    return xhr.responseText;
  }
  if (xhr.responseType === 'json') {
    try {
      return JSON.stringify(xhr.response);
    } catch (err) {
      console.warn(LOG_PREFIX, '无法序列化 json 响应', err);
      return undefined;
    }
  }
  captureLog('响应类型不是文本，跳过', xhr.responseType);
  return undefined;
}

/** 标记当前推文已明确失败的视频请求；后续成功响应会清除该记录 */
function captureVideoXHRError(url: string): void {
  const parsed = parseVideoResourceURL(url);
  if (parsed === undefined) {
    return;
  }
  const key = `${parsed.origin}${parsed.pathname}`;
  if (isScopedVideoKey(key)) {
    videoResources.failures.set(key, '网络请求失败');
  }
}

/** 复用页面 XHR 已取得的视频播放列表 / 二进制分片；缺失部分等待播放器后续加载 */
function captureVideoXHR(url: string, xhr: XMLHttpRequest): void {
  const parsed = parseVideoResourceURL(url);
  if (parsed === undefined) {
    return;
  }
  const key = `${parsed.origin}${parsed.pathname}`;
  if (!isScopedVideoKey(key)) {
    return;
  }
  if (xhr.status !== 200) {
    if (xhr.status === 0 || xhr.status >= 400) {
      videoResources.failures.set(key, `HTTP ${xhr.status}`);
    }
    return;
  }
  const pathname = parsed.pathname;
  if (pathname.endsWith('.m3u8')) {
    if (xhr.responseType !== '' && xhr.responseType !== 'text') {
      return;
    }
    const text = xhr.responseText;
    if (text.length > 0) {
      videoResources.playlists.set(key, text);
      videoResources.failures.delete(key);
    } else {
      videoResources.failures.set(key, '播放列表为空');
    }
    return;
  }
  if (xhr.responseType === 'arraybuffer') {
    const response = xhr.response as ArrayBuffer | null;
    if (
      response === null ||
      typeof response.byteLength !== 'number' ||
      response.byteLength === 0
    ) {
      videoResources.failures.set(key, '视频分片为空');
      return;
    }
    videoResources.media.set(key, new Uint8Array(response));
    videoResources.failures.delete(key);
    return;
  }
  if (xhr.responseType === 'blob') {
    const response = xhr.response as Blob | null;
    if (response === null) {
      videoResources.failures.set(key, '视频分片为空');
      return;
    }
    void response.arrayBuffer().then((buffer) => {
      if (buffer.byteLength === 0) {
        videoResources.failures.set(key, '视频分片为空');
        return;
      }
      videoResources.media.set(key, new Uint8Array(buffer));
      videoResources.failures.delete(key);
    });
  }
}

function hookNetwork(): boolean {
  try {
    // 只挂钩 XHR，不触碰 window.fetch。
    // 风控层会校验 window.fetch 的原生性（name/toString/身份），一旦被替换即判定
    // 环境被篡改并让请求直接失败（Firefox 下表现为页面级 NetworkError），
    // 登录等早期请求必炸。X 的 GraphQL 请求走 XHR，仅靠本挂钩即可拿到响应正文。
    const originalOpen = pageWindow.XMLHttpRequest.prototype.open;
    pageWindow.XMLHttpRequest.prototype.open = exportToPage(function (
      this: XMLHttpRequest,
      method: string,
      url: string | URL,
      ...rest: unknown[]
    ): void {
      const urlString = typeof url === 'string' ? url : url.href;
      if (TWEET_GRAPHQL_OPERATION_PATTERN.test(urlString)) {
        this.addEventListener('load', () => {
          // 解析失败只影响捕获，不能让异常冒泡到页面的 load 事件
          try {
            const body = readXHRBody(this);
            if (body !== undefined) {
              handleGraphQLResponse(urlString, body);
            }
          } catch (err) {
            console.error(LOG_PREFIX, '读取 XHR 响应失败', err);
          }
        });
      }
      if (isVideoTwimgURL(urlString)) {
        this.addEventListener('load', () => {
          captureVideoXHR(urlString, this);
        });
        this.addEventListener('error', () => {
          captureVideoXHRError(urlString);
        });
      }
      // 原样转发参数，不能补显式 undefined：Firefox 对显式传入的
      // async=undefined 会 ToBoolean 成 false，把原本异步的 XHR 变成同步，
      // 导致页面随后设置 timeout/responseType 时抛 DOMException
      Reflect.apply(originalOpen, this, [method, url, ...rest]);
    });
    return true;
  } catch (err) {
    console.error(LOG_PREFIX, '网络挂钩安装失败', err);
    return false;
  }
}

// #region 直接播放视频的 CORS 模式

function isDirectVideoURL(value: string): boolean {
  const parsed = parseVideoResourceURL(value);
  return (
    parsed !== undefined &&
    parsed.hostname === 'video.twimg.com' &&
    parsed.pathname.endsWith('.mp4')
  );
}

/**
 * GIF 等直接由 video 元素加载的 mp4 不会经过 XHR，页面 JS 拿不到原始字节；
 * 在设置源之前切到 CORS 模式，才能从已缓冲的播放流用 MediaRecorder 复用画面。
 * 只对当前推文已登记的视频范围生效；请求仍由页面播放器自己发起，不增加额外请求。
 */
function enableVideoCORS(element: HTMLMediaElement, source: string): void {
  if (
    !isDirectVideoURL(source) ||
    !isScopedVideoURL(source) ||
    element.crossOrigin !== null
  ) {
    return;
  }
  element.crossOrigin = 'anonymous';
}

function hookVideoSources(): void {
  const mediaProto = pageWindow.HTMLMediaElement.prototype;
  const srcDescriptor = Object.getOwnPropertyDescriptor(mediaProto, 'src');
  if (srcDescriptor?.get === undefined || srcDescriptor.set === undefined) {
    throw new Error('无法挂钩 HTMLMediaElement.src');
  }
  const originalGet = srcDescriptor.get;
  const originalSet = srcDescriptor.set;
  Object.defineProperty(mediaProto, 'src', {
    configurable: srcDescriptor.configurable,
    enumerable: srcDescriptor.enumerable,
    get: exportToPage(function (this: HTMLMediaElement): string {
      return originalGet.call(this);
    }),
    set: exportToPage(function (this: HTMLMediaElement, value: string): void {
      enableVideoCORS(this, value);
      originalSet.call(this, value);
    }),
  });
  const originalSetAttribute = mediaProto.setAttribute;
  mediaProto.setAttribute = exportToPage(function (
    this: HTMLMediaElement,
    name: string,
    value: string
  ): void {
    if (typeof value === 'string' && name.toLowerCase() === 'src') {
      enableVideoCORS(this, value);
    }
    originalSetAttribute.call(this, name, value);
  });
}

// #endregion

function hookHistory(): void {
  try {
    const wrapHistoryMethod = (method: 'pushState' | 'replaceState'): void => {
      const original = pageWindow.history[method];
      pageWindow.history[method] = exportToPage(function (
        this: History,
        data: unknown,
        unused: string,
        url?: string | URL | null
      ): void {
        original.call(this, data, unused, url);
        onURLChange();
      });
    };
    wrapHistoryMethod('pushState');
    wrapHistoryMethod('replaceState');
    pageWindow.addEventListener('popstate', onURLChange);
  } catch (err) {
    console.error(LOG_PREFIX, 'history 挂钩安装失败', err);
  }
}

// #endregion

// #region 响应解析

function handleGraphQLResponse(url: string, body: string): void {
  const expectedTweetId = currentTweetId;
  if (expectedTweetId === undefined) {
    return;
  }
  const operation = TWEET_GRAPHQL_OPERATION_PATTERN.exec(url)?.[1];
  if (operation === undefined) {
    return;
  }
  captureLog('收到推文详情响应', operation, `等待=${expectedTweetId}`);
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch (err) {
    console.warn(LOG_PREFIX, '响应不是合法 JSON', operation, err);
    return;
  }
  const tweetResult = findTweetResult(
    data,
    operation,
    expectedTweetId,
    captureLog
  );
  if (tweetResult === undefined) {
    captureLog('未找到目标推文，跳过', operation, expectedTweetId);
    return;
  }
  const tweetId = tweetIdOf(tweetResult);
  if (tweetId === capturedTweetId) {
    captureLog('已跳过（本次访问已捕获）', tweetId);
    return;
  }
  capturedTweetId = tweetId;
  armVideoScopes(collectMediaItems(tweetResult));
  clearCaptureTimer();
  captureLog('开始捕获推文', tweetId);
  const run = captureRun;
  // raw 层保存响应原文文本（不做裁剪），而非重新序列化
  void captureTweet(tweetResult, body, run).catch((err) => {
    console.error(LOG_PREFIX, '捕获失败', err);
    if (run === captureRun) {
      showCaptureHint('未能完整保存当前推文，未下载 HTML 文件。请稍后重试。');
    }
  });
}

// #endregion

// #region 媒体抓取

async function fetchImage(media: MediaItem): Promise<ImageEntry> {
  let data: string | undefined;
  try {
    // 用页面真实 fetch（沙箱 fetch 在 Greasemonkey 下可能是空壳）
    const response = await pageWindow.fetch(media.url);
    if (response.ok) {
      data = await blobToDataURL(await response.blob());
    } else {
      console.warn(LOG_PREFIX, `图片抓取失败 ${response.status}: ${media.url}`);
    }
  } catch (err) {
    console.warn(LOG_PREFIX, `图片抓取失败，仅保留原图 URL: ${media.url}`, err);
  }
  return { url: media.url, data };
}

function blobToDataURL(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve(String(reader.result)));
    reader.addEventListener('error', () =>
      reject(reader.error ?? new Error('读取数据失败'))
    );
    reader.readAsDataURL(blob);
  });
}

type CapturableVideoElement = HTMLVideoElement & {
  captureStream(): MediaStream;
};

function waitDelay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

function videoEntryType(media: MediaItem): VideoEntry['type'] {
  return media.type === 'animated_gif' ? 'animated_gif' : 'video';
}

function videoPosterKey(media: MediaItem): string | undefined {
  return normalizeVideoResourceURL(
    media.posterUrl ?? media.url.replace(/:orig$/, '')
  );
}

/** 按封面 poster 匹配推文对应的视频元素；GIF 的封面与 media_url_https 相同 */
function findMediaVideoElement(media: MediaItem): HTMLVideoElement | undefined {
  const posterKey = videoPosterKey(media);
  if (posterKey === undefined) {
    return undefined;
  }
  for (const video of Array.from(
    pageWindow.document.querySelectorAll('video')
  )) {
    if (
      video.poster !== '' &&
      normalizeVideoResourceURL(video.poster) === posterKey
    ) {
      return video;
    }
  }
  return undefined;
}

/** 直接播放时只接受当前源就是所选变体的元素，避免录到降级画质 */
function isDirectElementMatch(
  media: MediaItem,
  video: HTMLVideoElement
): boolean {
  if (media.videoUrl === undefined) {
    return false;
  }
  const selectedKey = normalizeVideoResourceURL(media.videoUrl);
  return (
    selectedKey !== undefined &&
    normalizeVideoResourceURL(video.currentSrc || video.src) === selectedKey
  );
}

function isFullyBuffered(video: HTMLVideoElement): boolean {
  const duration = video.duration;
  if (!Number.isFinite(duration) || duration <= 0) {
    return false;
  }
  const buffered = video.buffered;
  if (buffered.length === 0) {
    return false;
  }
  let coveredUntil = 0;
  for (let i = 0; i < buffered.length; i += 1) {
    const start = buffered.start(i);
    const end = buffered.end(i);
    if (start > coveredUntil + 0.1) {
      return false;
    }
    if (end > coveredUntil) {
      coveredUntil = end;
    }
  }
  return buffered.start(0) <= 0.1 && coveredUntil >= duration - 0.1;
}

/**
 * 从页面已缓冲的视频播放流录制一段完整视频（GIF 等 direct media 路径的唯一零请求来源）。
 * 录制期间暂停循环并从 0 播完，结束后恢复播放器原有状态。
 */
async function recordBufferedVideo(video: HTMLVideoElement): Promise<Blob> {
  if (
    typeof pageWindow.MediaRecorder === 'undefined' ||
    !Number.isFinite(video.duration) ||
    video.duration <= 0
  ) {
    throw new Error('当前浏览器无法录制直接播放的视频');
  }
  const capturable = video as Partial<CapturableVideoElement>;
  if (typeof capturable.captureStream !== 'function') {
    throw new Error('当前浏览器无法从视频元素取得录制流');
  }
  const mimeType = [
    'video/mp4',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ].find((candidate) => pageWindow.MediaRecorder.isTypeSupported(candidate));
  if (mimeType === undefined) {
    throw new Error('当前浏览器没有可用的视频录制格式');
  }
  const previousLoop = video.loop;
  const previousTime = video.currentTime;
  const wasPaused = video.paused;
  const chunks: Blob[] = [];
  let ended = false;
  let stream: MediaStream | undefined;
  let recorder: MediaRecorder | undefined;
  let stopped: Promise<void> | undefined;
  try {
    stream = capturable.captureStream!();
    const activeRecorder = new pageWindow.MediaRecorder(stream, { mimeType });
    recorder = activeRecorder;
    stopped = new Promise<void>((resolve) => {
      activeRecorder.addEventListener('stop', () => resolve(), { once: true });
    });
    activeRecorder.addEventListener('dataavailable', (event) => {
      if (event.data.size > 0) {
        chunks.push(event.data);
      }
    });
    const reachedEnd = new Promise<void>((resolve) => {
      video.addEventListener(
        'ended',
        () => {
          ended = true;
          resolve();
        },
        { once: true }
      );
    });
    video.loop = false;
    video.currentTime = 0;
    activeRecorder.start();
    await video.play();
    await Promise.race([reachedEnd, waitDelay(video.duration * 1000 + 5000)]);
  } finally {
    if (recorder !== undefined && recorder.state !== 'inactive') {
      recorder.stop();
      if (stopped !== undefined) {
        await stopped;
      }
    }
    stream?.getTracks().forEach((track) => track.stop());
    video.loop = previousLoop;
    video.currentTime = previousTime;
    if (wasPaused) {
      video.pause();
    } else {
      void video.play();
    }
  }
  if (!ended || chunks.length === 0) {
    throw new Error('视频录制未完成');
  }
  return new Blob(chunks, { type: mimeType });
}

function partsToDataURL(
  parts: readonly Uint8Array[],
  mimeType: string
): Promise<string> {
  const buffers = parts.map((part) => {
    const buffer = new ArrayBuffer(part.byteLength);
    new Uint8Array(buffer).set(part);
    return buffer;
  });
  return blobToDataURL(new Blob(buffers, { type: mimeType }));
}

/**
 * 尝试为单个视频媒体取得完整数据：优先复用 XHR 的 HLS/mp4 数据，
 * GIF 等直接播放路径从已缓冲的播放流录制。数据未就绪时返回 undefined。
 */
async function captureVideoEntry(
  media: MediaItem
): Promise<VideoEntry | undefined> {
  const assembled = assembleCapturedVideo(media, videoResources);
  if (assembled !== undefined) {
    const entry: VideoEntry = {
      type: videoEntryType(media),
      data: await partsToDataURL(assembled.parts, assembled.mimeType),
    };
    captureLog(
      '已取得视频数据',
      media.mediaKey,
      assembled.parts.reduce((sum, part) => sum + part.byteLength, 0),
      '字节'
    );
    return entry;
  }
  if (media.videoUrl === undefined) {
    return undefined;
  }
  const video = findMediaVideoElement(media);
  if (video === undefined) {
    return undefined;
  }
  const directMatch = isDirectElementMatch(media, video);
  if (directMatch && video.error !== null) {
    throw new Error(`页面视频加载失败（错误码 ${video.error.code}）`);
  }
  if (!directMatch || !isFullyBuffered(video)) {
    return undefined;
  }
  captureLog(
    '从页面缓冲录制视频',
    media.mediaKey,
    `${video.duration.toFixed(1)}s`
  );
  const blob = await recordBufferedVideo(video);
  const entry: VideoEntry = {
    type: videoEntryType(media),
    data: await blobToDataURL(blob),
  };
  captureLog('已录制视频', media.mediaKey, blob.size, '字节', blob.type);
  return entry;
}

/**
 * 等待当前推文的全部视频数据完整就绪；不设固定截止时间。
 * 捕获会话失效时返回 undefined，由调用方放弃本次保存。
 */
async function captureVideoEntries(
  mediaItems: MediaItem[],
  isActive: () => boolean
): Promise<Record<string, VideoEntry> | undefined> {
  const videoCount = mediaItems.filter(hasVideoSource).length;
  if (videoCount === 0) {
    return {};
  }
  captureLog('等待页面加载视频数据', videoCount, '个');
  return waitForVideoEntries(mediaItems, {
    attempt: captureVideoEntry,
    wait: () => waitDelay(VIDEO_CAPTURE_POLL_MS),
    isActive,
  });
}

function loadImage(src: string): Promise<HTMLImageElement | undefined> {
  return new Promise((resolve) => {
    const img = new Image();
    img.addEventListener('load', () => resolve(img));
    img.addEventListener('error', () => resolve(undefined));
    img.src = src;
  });
}

/**
 * 校验相邻分片在切割线两侧的像素是否连续：跨片差异应接近片内基线。
 * 任一接缝不连续即判定不是同一张图的分片，防止把无关同尺寸图片误拼。
 */
function verifySeams(
  context: CanvasRenderingContext2D,
  layout: PanoramaLayout
): boolean {
  for (let i = 0; i < layout.places.length - 1; i += 1) {
    const prev = layout.places[i]!;
    const next = layout.places[i + 1]!;
    let between: number;
    let prevWithin: number;
    let nextWithin: number;
    if (layout.direction === 'horizontal') {
      const strip = (x: number): Uint8ClampedArray =>
        context.getImageData(x, 0, 1, layout.height).data;
      between = meanAbsChannelDiff(
        strip(prev.x + prev.width - 1),
        strip(next.x)
      );
      prevWithin = meanAbsChannelDiff(
        strip(prev.x + prev.width - 2),
        strip(prev.x + prev.width - 1)
      );
      nextWithin = meanAbsChannelDiff(strip(next.x), strip(next.x + 1));
    } else {
      const strip = (y: number): Uint8ClampedArray =>
        context.getImageData(0, y, layout.width, 1).data;
      between = meanAbsChannelDiff(
        strip(prev.y + prev.height - 1),
        strip(next.y)
      );
      prevWithin = meanAbsChannelDiff(
        strip(prev.y + prev.height - 2),
        strip(prev.y + prev.height - 1)
      );
      nextWithin = meanAbsChannelDiff(strip(next.y), strip(next.y + 1));
    }
    const within = (prevWithin + nextWithin) / 2;
    if (!isEdgeContinuous(between, within)) {
      captureLog(
        '分片边缘不连续，判定非同一张图的分片',
        `between=${between.toFixed(1)}`,
        `within=${within.toFixed(1)}`
      );
      return false;
    }
  }
  return true;
}

/** canvas 导出：优先 AVIF，其次 WebP，浏览器都不支持时退回 JPEG（按返回前缀判断实际编码） */
function canvasToDataURL(canvas: HTMLCanvasElement): string {
  const avif = canvas.toDataURL('image/avif', 0.9);
  if (avif.startsWith('data:image/avif')) {
    return avif;
  }
  const webp = canvas.toDataURL('image/webp', 0.9);
  if (webp.startsWith('data:image/webp')) {
    return webp;
  }
  return canvas.toDataURL('image/jpeg', 0.9);
}

/** 把分片按布局拼成一张完整图，返回 data URL；任一片加载失败或边缘不连续则放弃拼接 */
async function stitchPanorama(
  group: MediaItem[],
  images: Record<string, ImageEntry>
): Promise<string | undefined> {
  const layout = panoramaLayout(group);
  if (layout === undefined) {
    return undefined;
  }
  const canvas = document.createElement('canvas');
  canvas.width = layout.width;
  canvas.height = layout.height;
  const context = canvas.getContext('2d');
  if (context === null) {
    return undefined;
  }
  const loaded = await Promise.all(
    group.map((item) => {
      const entry = images[item.mediaKey];
      const src = entry === undefined ? undefined : (entry.data ?? entry.url);
      return src === undefined ? Promise.resolve(undefined) : loadImage(src);
    })
  );
  if (loaded.some((img) => img === undefined)) {
    return undefined;
  }
  for (let i = 0; i < loaded.length; i += 1) {
    const place = layout.places[i]!;
    context.drawImage(loaded[i]!, place.x, place.y, place.width, place.height);
  }
  if (!verifySeams(context, layout)) {
    return undefined;
  }
  return canvasToDataURL(canvas);
}

// #endregion

// #region 下载与页面提示

function makeFilename(tweetResult: Record<string, unknown>): string {
  // 沿用 downloadFile 默认命名形态（URL 末段 + 页面标题），扩展名 .html；
  // URL 末段取推文 id，子路径（如 /photo/1）下仍稳定；含推文发布时间时附加日期
  const tweetId = tweetIdOf(tweetResult) ?? '';
  const createdAt = tweetCreatedAt(tweetResult);
  const date = createdAt === undefined ? '' : ` ${formatUTCDate(createdAt)}`;
  const title = document.title.replace(/[\\/:*?"<>|]/g, '_').trim();
  return `${tweetId} ${title}${date}.html`;
}

async function captureTweet(
  tweetResult: Record<string, unknown>,
  rawResponse: string,
  run: number
): Promise<void> {
  const isActive = (): boolean => run === captureRun;
  const mediaItems = collectMediaItems(tweetResult);
  captureLog('抓取媒体图片', mediaItems.length, '张');
  const images: Record<string, ImageEntry> = {};
  const [videos] = await Promise.all([
    captureVideoEntries(mediaItems, isActive),
    Promise.all(
      mediaItems.map(async (media) => {
        images[media.mediaKey] = await fetchImage(media);
      })
    ),
  ]);
  if (videos === undefined || !isActive()) {
    captureLog('推文已切换，取消本次保存');
    return;
  }
  // 检测并拼合分片全景图：同一 display_url 且尺寸一致（±1px）的媒体为一张图的分片，
  // 拼合成功才建立组映射（正文按组渲染一次），失败则保留原分片逐张渲染
  const groups = groupSlicedMedia(mediaItems);
  const groupRefs = new Map<string, string>();
  for (const group of groups) {
    const groupKey = group[0]?.displayUrl;
    if (groupKey === undefined) {
      continue;
    }
    const stitched = await stitchPanorama(group, images);
    if (stitched === undefined) {
      captureLog('分片拼接失败，保留原分片', groupKey);
      continue;
    }
    for (const item of group) {
      groupRefs.set(item.mediaKey, groupKey);
    }
    // 拼合图无对应源图 URL，只写内联数据
    images[groupKey] = { data: stitched };
    captureLog('已拼合分片全景图', groupKey);
  }
  if (!isActive()) {
    captureLog('推文已切换，取消本次保存');
    return;
  }
  const html = renderDocument(
    tweetResult,
    rawResponse,
    images,
    groupRefs,
    videos
  );
  captureLog('生成 HTML', `${html.length} 字节`);
  const filename = makeFilename(tweetResult);
  downloadFile(new Blob([html], { type: 'text/html' }), filename);
  const tweetId = tweetIdOf(tweetResult) ?? '';
  captureLog('已保存为 HTML', tweetId, filename);
}

/** 页面提示：轻量、不阻塞页面、可点击或自动消失 */
function showCaptureHint(
  message = '未能捕获到推文数据（可能内容受限或加载超时）'
): void {
  captureLog('显示页面提示', message, location.pathname);
  const hint = document.createElement('div');
  hint.textContent = message;
  Object.assign(hint.style, {
    position: 'fixed',
    top: '16px',
    right: '16px',
    zIndex: '2147483647',
    padding: '10px 14px',
    background: 'rgba(15, 20, 25, 0.9)',
    color: '#fff',
    borderRadius: '8px',
    fontSize: '14px',
    boxShadow: '0 2px 12px rgba(0, 0, 0, 0.3)',
    cursor: 'pointer',
  } satisfies Partial<CSSStyleDeclaration>);
  hint.addEventListener('click', () => hint.remove());
  document.documentElement.append(hint);
  window.setTimeout(() => hint.remove(), HINT_AUTO_DISMISS_MS);
}

// #endregion

const xhrHooked = hookNetwork();
hookVideoSources();
hookHistory();
onURLChange();
captureLog(
  '脚本已启动',
  location.href,
  `xhr=${xhrHooked ? '已挂钩' : '未挂钩'}`,
  'video=已挂钩'
);
