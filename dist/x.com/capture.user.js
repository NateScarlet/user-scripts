// ==UserScript==
// @name     X (Twitter) 推文捕获
// @namespace https://github.com/NateScarlet/user-scripts
// @description 在推文详情页自动把当前推文保存为自包含 HTML 文件
// @include  https://x.com/*
// @include  https://twitter.com/*
// @grant    unsafeWindow
// @run-at   document-start
// @version   2027.01.01+5ddfca0b
// ==/UserScript==

"use strict";
(() => {
  // src/utils/urlLastPart.ts
  function urlLastPart(url) {
    return url.split("/").filter((i) => i).slice(-1)[0];
  }

  // src/utils/downloadFile.ts
  function downloadFile(file, filename = `${urlLastPart(location.pathname)} ${document.title}.md`) {
    const anchor = document.createElement("a");
    anchor.href = URL.createObjectURL(file);
    anchor.download = filename;
    anchor.style["display"] = "none";
    document.body.append(anchor);
    anchor.click();
    setTimeout(() => {
      document.body.removeChild(anchor);
      URL.revokeObjectURL(anchor.href);
    }, 0);
  }

  // src/x.com/capture-lib.ts
  var TWEET_GRAPHQL_OPERATION_PATTERN = /\/graphql\/.+?\/(TweetDetail|TweetResultByRestId)(?:[?&]|$)/;
  var TWEET_STATUS_PATTERN = /^\/(?:i\/status\/(\d+)|[^/]+\/status\/(\d+))(?:\/.*)?$/;
  var TWITTER_DATE_PATTERN = /^[A-Za-z]{3} ([A-Za-z]{3}) (\d{2}) (\d{2}):(\d{2}):(\d{2}) ([+-]\d{4}) (\d{4})$/;
  var MONTH_INDEX = {
    Jan: 0,
    Feb: 1,
    Mar: 2,
    Apr: 3,
    May: 4,
    Jun: 5,
    Jul: 6,
    Aug: 7,
    Sep: 8,
    Oct: 9,
    Nov: 10,
    Dec: 11
  };
  var MAX_QUOTED_DEPTH = 3;
  function isPlainObject(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }
  function asString(value) {
    return typeof value === "string" ? value : void 0;
  }
  function matchTweetId(pathname) {
    const match = TWEET_STATUS_PATTERN.exec(pathname);
    return match?.[1] ?? match?.[2];
  }
  function normalizeTweetResult(result) {
    if (!isPlainObject(result)) {
      return void 0;
    }
    if (result.__typename === "Tweet") {
      return result;
    }
    if (result.__typename === "TweetWithVisibilityResults") {
      return isPlainObject(result.tweet) ? result.tweet : void 0;
    }
    return void 0;
  }
  function tweetIdOf(tweetResult) {
    const restId = asString(tweetResult.rest_id);
    if (restId !== void 0) {
      return restId;
    }
    const legacy = tweetResult.legacy;
    return isPlainObject(legacy) ? asString(legacy.id_str) : void 0;
  }
  function findTweetResult(data, operation, expectedTweetId, log = () => void 0) {
    const root = isPlainObject(data) ? data.data : void 0;
    if (!isPlainObject(root)) {
      log("响应中没有 data 节点");
      return void 0;
    }
    if (operation === "TweetDetail") {
      const conversation = root.threaded_conversation_with_injections_v2;
      if (!isPlainObject(conversation)) {
        log("响应中没有 threaded_conversation_with_injections_v2 节点");
        return void 0;
      }
      const instructions = conversation.instructions;
      if (!Array.isArray(instructions)) {
        log("响应中 instructions 缺失");
        return void 0;
      }
      for (const instruction of instructions) {
        if (!isPlainObject(instruction) || instruction.type !== "TimelineAddEntries") {
          continue;
        }
        const entries = instruction.entries;
        if (!Array.isArray(entries)) {
          continue;
        }
        for (const entry of entries) {
          if (!isPlainObject(entry)) {
            continue;
          }
          const entryId = asString(entry.entryId);
          if (entryId === void 0 || !entryId.startsWith("tweet-")) {
            continue;
          }
          const itemContent = isPlainObject(entry.content) ? entry.content.itemContent : void 0;
          const tweetResults = isPlainObject(itemContent) ? itemContent.tweet_results : void 0;
          const tweetResult2 = isPlainObject(tweetResults) ? normalizeTweetResult(tweetResults.result) : void 0;
          if (tweetResult2 !== void 0 && tweetIdOf(tweetResult2) === expectedTweetId) {
            return tweetResult2;
          }
          log(
            "TimelineAddEntries 中推文条目不匹配",
            entryId,
            `等待=${expectedTweetId}`
          );
        }
      }
      log("TimelineAddEntries 中未找到目标推文", expectedTweetId);
      return void 0;
    }
    const tweetResult = root.tweetResult;
    if (!isPlainObject(tweetResult)) {
      log("响应中没有 tweetResult 节点");
      return void 0;
    }
    const normalized = normalizeTweetResult(tweetResult.result);
    if (normalized === void 0 || tweetIdOf(normalized) !== expectedTweetId) {
      log("TweetResultByRestId 不匹配目标推文", expectedTweetId);
      return void 0;
    }
    return normalized;
  }
  var NAMED_ENTITY_VALUES = {
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    amp: "&"
  };
  var HTML_ENTITY_PATTERN = /&(lt|gt|quot|apos|amp|#\d+|#x[0-9a-fA-F]+);/g;
  function decodeHTMLText(text) {
    return text.replace(HTML_ENTITY_PATTERN, (entity, name) => {
      const named = NAMED_ENTITY_VALUES[name];
      if (named !== void 0) {
        return named;
      }
      if (name.startsWith("#x")) {
        return String.fromCodePoint(parseInt(name.slice(2), 16));
      }
      return String.fromCodePoint(parseInt(name.slice(1), 10));
    });
  }
  function extractAuthor(tweetResult) {
    const core = tweetResult.core;
    if (!isPlainObject(core)) {
      return void 0;
    }
    const userResults = core.user_results;
    if (!isPlainObject(userResults)) {
      return void 0;
    }
    const user = userResults.result;
    if (!isPlainObject(user)) {
      return void 0;
    }
    const userCore = isPlainObject(user.core) ? user.core : void 0;
    const userLegacy = isPlainObject(user.legacy) ? user.legacy : void 0;
    const name = decodeHTMLText(
      asString(userCore?.name) ?? asString(userLegacy?.name) ?? ""
    );
    const screenName = decodeHTMLText(
      asString(userCore?.screen_name) ?? asString(userLegacy?.screen_name) ?? ""
    );
    if (name === "" && screenName === "") {
      return void 0;
    }
    return { name, screenName };
  }
  function tweetText(tweetResult) {
    const noteTweet = tweetResult.note_tweet;
    if (isPlainObject(noteTweet)) {
      const noteTweetResults = noteTweet.note_tweet_results;
      if (isPlainObject(noteTweetResults)) {
        const noteResult = noteTweetResults.result;
        if (isPlainObject(noteResult)) {
          const noteText = asString(noteResult.text);
          if (noteText !== void 0) {
            return decodeHTMLText(noteText);
          }
        }
      }
    }
    const legacy = tweetResult.legacy;
    return isPlainObject(legacy) ? decodeHTMLText(asString(legacy.full_text) ?? "") : "";
  }
  function tweetTranslation(tweetResult) {
    const grok = tweetResult.grok_translated_post_with_availability;
    if (!isPlainObject(grok) || grok.is_available !== true) {
      return void 0;
    }
    const data = grok.data;
    if (!isPlainObject(data)) {
      return void 0;
    }
    const translation = asString(data.translation);
    if (translation === void 0) {
      return void 0;
    }
    return {
      translation: decodeHTMLText(translation),
      sourceLanguage: asString(data.source_language) ?? "",
      destinationLanguage: asString(data.destination_language) ?? ""
    };
  }
  function parseTwitterDate(input) {
    if (input === void 0) {
      return void 0;
    }
    const match = TWITTER_DATE_PATTERN.exec(input);
    if (match !== null) {
      const month = MONTH_INDEX[match[1]];
      if (month !== void 0) {
        const tz = match[6];
        const tzOffsetMinutes = (parseInt(tz.slice(1, 3), 10) * 60 + parseInt(tz.slice(3), 10)) * (tz[0] === "-" ? -1 : 1);
        return new Date(
          Date.UTC(
            parseInt(match[7], 10),
            month,
            parseInt(match[2], 10),
            parseInt(match[3], 10),
            parseInt(match[4], 10) - tzOffsetMinutes,
            parseInt(match[5], 10)
          )
        );
      }
    }
    const fallback = new Date(input);
    return Number.isNaN(fallback.getTime()) ? void 0 : fallback;
  }
  function tweetCreatedAt(tweetResult) {
    const legacy = tweetResult.legacy;
    return isPlainObject(legacy) ? parseTwitterDate(asString(legacy.created_at)) : void 0;
  }
  function quotedTweetResult(tweetResult) {
    const quotedStatusResult = tweetResult.quoted_status_result;
    return isPlainObject(quotedStatusResult) ? normalizeTweetResult(quotedStatusResult.result) : void 0;
  }
  function extractVideoVariantURLs(item) {
    const videoInfo = isPlainObject(item.video_info) ? item.video_info : void 0;
    if (!Array.isArray(videoInfo?.variants)) {
      return {};
    }
    let videoUrl;
    let videoBitrate = -Infinity;
    let hlsUrl;
    let hlsBitrate = -Infinity;
    for (const variant of videoInfo.variants) {
      if (!isPlainObject(variant)) {
        continue;
      }
      const url = asString(variant.url);
      const contentType = asString(variant.content_type)?.toLowerCase();
      if (url === void 0 || contentType === void 0) {
        continue;
      }
      const bitrate = typeof variant.bitrate === "number" && Number.isFinite(variant.bitrate) ? variant.bitrate : -Infinity;
      if (contentType === "video/mp4") {
        if (bitrate > videoBitrate) {
          videoBitrate = bitrate;
          videoUrl = url;
        }
      } else if (contentType === "application/x-mpegurl") {
        if (hlsUrl === void 0 || bitrate > hlsBitrate) {
          hlsBitrate = bitrate;
          hlsUrl = url;
        }
      }
    }
    return {
      ...videoUrl === void 0 ? {} : { videoUrl },
      ...hlsUrl === void 0 ? {} : { hlsUrl }
    };
  }
  function extractMedia(tweetResult) {
    const legacy = tweetResult.legacy;
    if (!isPlainObject(legacy)) {
      return [];
    }
    const extendedEntities = legacy.extended_entities;
    if (!isPlainObject(extendedEntities)) {
      return [];
    }
    const media = extendedEntities.media;
    if (!Array.isArray(media)) {
      return [];
    }
    const result = [];
    for (const item of media) {
      if (!isPlainObject(item)) {
        continue;
      }
      const mediaKey = asString(item.media_key);
      const mediaUrlHttps = asString(item.media_url_https);
      if (mediaKey === void 0 || mediaUrlHttps === void 0) {
        continue;
      }
      const type = asString(item.type) ?? "photo";
      const isVideoType = type === "video" || type === "animated_gif";
      const originalInfo = isPlainObject(item.original_info) ? item.original_info : void 0;
      const width = typeof originalInfo?.width === "number" ? originalInfo.width : void 0;
      const height = typeof originalInfo?.height === "number" ? originalInfo.height : void 0;
      const altTextRaw = asString(item.ext_alt_text);
      result.push({
        mediaKey,
        url: originalMediaURL(mediaUrlHttps, type),
        type,
        ...isVideoType ? {
          posterUrl: mediaUrlHttps,
          ...extractVideoVariantURLs(item)
        } : {},
        altText: altTextRaw === void 0 ? void 0 : decodeHTMLText(altTextRaw),
        width,
        height,
        displayUrl: asString(item.display_url),
        tcoUrl: asString(item.url),
        indices: Array.isArray(item.indices) && typeof item.indices[0] === "number" && typeof item.indices[1] === "number" ? [item.indices[0], item.indices[1]] : void 0
      });
    }
    return result;
  }
  function groupSlicedMedia(items) {
    const groups = [];
    let current = [];
    for (const item of items) {
      const canJoin = item.type === "photo" && current[0]?.type === "photo" && item.displayUrl !== void 0 && item.width !== void 0 && item.height !== void 0 && item.displayUrl === current[0].displayUrl && Math.abs((current[0].width ?? 0) - item.width) <= 1 && Math.abs((current[0].height ?? 0) - item.height) <= 1;
      if (canJoin) {
        current.push(item);
      } else {
        if (current.length >= 2 && current[0]?.type === "photo") {
          groups.push(current);
        }
        current = [item];
      }
    }
    if (current.length >= 2 && current[0]?.type === "photo") {
      groups.push(current);
    }
    return groups;
  }
  function panoramaLayout(group) {
    const first = group[0];
    if (first === void 0 || first.width === void 0 || first.height === void 0) {
      return void 0;
    }
    const horizontal = first.height >= first.width;
    let width = 0;
    let height = 0;
    const places = [];
    for (const item of group) {
      const w = item.width ?? first.width;
      const h = item.height ?? first.height;
      places.push(
        horizontal ? { x: width, y: 0, width: w, height: h } : { x: 0, y: height, width: w, height: h }
      );
      if (horizontal) {
        width += w;
        height = Math.max(height, h);
      } else {
        height += h;
        width = Math.max(width, w);
      }
    }
    return {
      width,
      height,
      direction: horizontal ? "horizontal" : "vertical",
      places
    };
  }
  function meanAbsChannelDiff(a, b) {
    if (a.length !== b.length || a.length === 0) {
      return Infinity;
    }
    let sum = 0;
    const channels = a.length / 4 * 3;
    for (let i = 0; i < a.length; i += 4) {
      sum += Math.abs(a[i] - b[i]);
      sum += Math.abs(a[i + 1] - b[i + 1]);
      sum += Math.abs(a[i + 2] - b[i + 2]);
    }
    return sum / channels;
  }
  var EDGE_CONTINUITY_FACTOR = 2;
  var EDGE_CONTINUITY_EPSILON = 8;
  function isEdgeContinuous(between, within) {
    return Number.isFinite(between) && Number.isFinite(within) && between <= within * EDGE_CONTINUITY_FACTOR + EDGE_CONTINUITY_EPSILON;
  }
  function originalMediaURL(mediaUrl, type) {
    if (type === "photo") {
      const match = /^(https?:\/\/pbs\.twimg\.com\/media\/.+)\.(\w+)$/.exec(
        mediaUrl
      );
      if (match === null) {
        return `${mediaUrl}?name=orig`;
      }
      return `${match[1]}?format=${match[2]}&name=orig`;
    }
    const thumbnailURL = new URL(mediaUrl);
    thumbnailURL.pathname += ":orig";
    return thumbnailURL.href;
  }
  function collectMediaItems(tweetResult, depth = 0) {
    const items = extractMedia(tweetResult);
    if (depth < MAX_QUOTED_DEPTH) {
      const quoted = quotedTweetResult(tweetResult);
      if (quoted !== void 0) {
        items.push(...collectMediaItems(quoted, depth + 1));
      }
    }
    return items;
  }
  function normalizeVideoResourceURL(url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        return void 0;
      }
      return `${parsed.origin}${parsed.pathname}`;
    } catch {
      return void 0;
    }
  }
  function resolveResourceURL(uri, baseURL) {
    try {
      return new URL(uri, baseURL).href;
    } catch {
      return void 0;
    }
  }
  function parseAttributeList(input) {
    const attributes = /* @__PURE__ */ new Map();
    const pattern = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
    for (const match of input.matchAll(pattern)) {
      const name = match[1];
      let value = match[2];
      if (name === void 0 || value === void 0) {
        continue;
      }
      if (value.startsWith('"') && value.endsWith('"')) {
        value = value.slice(1, -1);
      }
      attributes.set(name, value);
    }
    return attributes;
  }
  function selectHlsMediaPlaylistURL(text, playlistURL) {
    let sawStreamInfo = false;
    let pendingBandwidth;
    let bestBandwidth = -Infinity;
    let bestURL;
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line === "") {
        continue;
      }
      if (line.startsWith("#EXT-X-STREAM-INF:")) {
        sawStreamInfo = true;
        const attributes = parseAttributeList(
          line.slice("#EXT-X-STREAM-INF:".length)
        );
        const bandwidth = Number(attributes.get("BANDWIDTH"));
        pendingBandwidth = Number.isFinite(bandwidth) ? bandwidth : void 0;
        continue;
      }
      if (line.startsWith("#")) {
        continue;
      }
      if (pendingBandwidth !== void 0 && pendingBandwidth > bestBandwidth) {
        const resolved = resolveResourceURL(line, playlistURL);
        if (resolved !== void 0) {
          bestBandwidth = pendingBandwidth;
          bestURL = resolved;
        }
      }
      pendingBandwidth = void 0;
    }
    return sawStreamInfo ? bestURL : playlistURL;
  }
  function parseHlsMediaPartURLs(text, playlistURL) {
    if (!text.startsWith("#EXTM3U") || !/^#EXT-X-ENDLIST\s*$/m.test(text)) {
      return void 0;
    }
    const parts = [];
    let hasMap = false;
    let segmentCount = 0;
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line === "") {
        continue;
      }
      if (line.startsWith("#EXT-X-MAP:")) {
        const uri = parseAttributeList(line.slice("#EXT-X-MAP:".length)).get(
          "URI"
        );
        const resolved2 = uri === void 0 ? void 0 : resolveResourceURL(uri, playlistURL);
        if (resolved2 === void 0) {
          return void 0;
        }
        parts.push(resolved2);
        hasMap = true;
        continue;
      }
      if (line.startsWith("#EXT-X-KEY:")) {
        const method = parseAttributeList(line.slice("#EXT-X-KEY:".length)).get("METHOD")?.toUpperCase();
        if (method !== "NONE") {
          return void 0;
        }
        continue;
      }
      if (line.startsWith("#EXT-X-BYTERANGE:")) {
        return void 0;
      }
      if (line.startsWith("#")) {
        continue;
      }
      const resolved = resolveResourceURL(line, playlistURL);
      if (resolved === void 0) {
        return void 0;
      }
      parts.push(resolved);
      segmentCount += 1;
    }
    return hasMap && segmentCount > 0 ? parts : void 0;
  }
  function assembleCapturedVideo(media, resources) {
    const failures = resources.failures;
    const failureOf = (key) => key === void 0 ? void 0 : failures?.get(key);
    if (media.videoUrl !== void 0) {
      const key = normalizeVideoResourceURL(media.videoUrl);
      const bytes = key === void 0 ? void 0 : resources.media.get(key);
      if (bytes !== void 0 && bytes.byteLength > 0) {
        return { parts: [bytes], mimeType: "video/mp4" };
      }
      if (media.hlsUrl === void 0) {
        const failure = failureOf(key);
        if (failure !== void 0) {
          throw new Error(`视频资源不可用: ${failure}`);
        }
      }
    }
    if (media.hlsUrl === void 0) {
      return void 0;
    }
    const masterKey = normalizeVideoResourceURL(media.hlsUrl);
    const masterText = masterKey === void 0 ? void 0 : resources.playlists.get(masterKey);
    if (masterText === void 0) {
      const failure = failureOf(masterKey);
      if (failure !== void 0) {
        throw new Error(`视频播放列表不可用: ${failure}`);
      }
      return void 0;
    }
    const mediaPlaylistURL = selectHlsMediaPlaylistURL(masterText, media.hlsUrl);
    if (mediaPlaylistURL === void 0) {
      throw new Error("HLS 主播放列表不是可保存的点播视频");
    }
    const mediaPlaylistKey = normalizeVideoResourceURL(mediaPlaylistURL);
    const mediaPlaylistText = mediaPlaylistKey === void 0 ? void 0 : resources.playlists.get(mediaPlaylistKey);
    if (mediaPlaylistText === void 0) {
      const failure = failureOf(mediaPlaylistKey);
      if (failure !== void 0) {
        throw new Error(`视频播放列表不可用: ${failure}`);
      }
      return void 0;
    }
    const partURLs = parseHlsMediaPartURLs(mediaPlaylistText, mediaPlaylistURL);
    if (partURLs === void 0) {
      throw new Error("HLS 媒体播放列表不是可保存的点播视频");
    }
    const parts = [];
    for (const partURL of partURLs) {
      const key = normalizeVideoResourceURL(partURL);
      const bytes = key === void 0 ? void 0 : resources.media.get(key);
      if (bytes === void 0 || bytes.byteLength === 0) {
        const failure = failureOf(key);
        if (failure !== void 0) {
          throw new Error(`视频分片不可用: ${failure}`);
        }
        return void 0;
      }
      parts.push(bytes);
    }
    return { parts, mimeType: "video/mp4" };
  }
  function hasVideoSource(media) {
    return media.videoUrl !== void 0 || media.hlsUrl !== void 0;
  }
  async function waitForVideoEntries(mediaItems, waiter) {
    const pending = /* @__PURE__ */ new Map();
    for (const media of mediaItems) {
      if (hasVideoSource(media)) {
        pending.set(media.mediaKey, media);
      }
    }
    const entries = {};
    while (pending.size > 0) {
      if (!waiter.isActive()) {
        return void 0;
      }
      let progressed = false;
      for (const media of [...pending.values()]) {
        if (!waiter.isActive()) {
          return void 0;
        }
        const entry = await waiter.attempt(media);
        if (entry !== void 0) {
          entries[media.mediaKey] = entry;
          pending.delete(media.mediaKey);
          progressed = true;
        }
      }
      if (pending.size > 0 && !progressed) {
        await waiter.wait();
      }
    }
    return entries;
  }
  function pad2(value) {
    return String(value).padStart(2, "0");
  }
  function formatUTCDate(date) {
    return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(
      date.getUTCDate()
    )}`;
  }
  function formatDateTime(date) {
    return `${formatUTCDate(date)} ${pad2(date.getUTCHours())}:${pad2(
      date.getUTCMinutes()
    )} UTC`;
  }
  function escapeHTMLText(text) {
    return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function renderText(text) {
    return escapeHTMLText(text).replace(
      /(https?:\/\/[^\s<]+)/g,
      '<a href="$1" rel="nofollow">$1</a>'
    );
  }
  function removeMediaLinks(text, media) {
    if (media.length === 0 || text === "") {
      return text;
    }
    const seen = /* @__PURE__ */ new Set();
    for (const m of media) {
      if (m.tcoUrl === void 0 || seen.has(m.tcoUrl)) {
        continue;
      }
      seen.add(m.tcoUrl);
      text = text.split(m.tcoUrl).join("");
    }
    return text.replace(/\s+/g, " ").trim();
  }
  function tweetURL(tweetResult) {
    const id = tweetIdOf(tweetResult) ?? "";
    const author = extractAuthor(tweetResult);
    const base = author?.screenName ? `https://x.com/${author.screenName}` : "https://x.com/i";
    return `${base}/status/${id}`;
  }
  function buildTitle(author, text) {
    const prefix = author?.name ? `${author.name} (@${author.screenName})` : "推文";
    const excerpt = text.replace(/https?:\/\/[^\s<]+/g, "").replace(/\s+/g, " ").trim().slice(0, 100);
    return `${prefix} 在 X 上：${excerpt || "（无正文）"}`;
  }
  function renderMedia(media, video) {
    if (media.type === "video" || media.type === "animated_gif") {
      if (video === void 0) {
        throw new Error(`视频缺少内嵌视频数据: ${media.mediaKey}`);
      }
      const label = media.altText === void 0 ? "" : ` aria-label="${escapeHTMLText(media.altText)}"`;
      return `<figure class="capture-media-item capture-media-video">
  <capture-video id="capture-video-${escapeHTMLText(media.mediaKey)}"${label}></capture-video>
</figure>`;
    }
    const alt = media.altText === void 0 ? "" : ` alt="${escapeHTMLText(media.altText)}"`;
    return `<figure class="capture-media-item">
  <capture-image ref="${escapeHTMLText(media.mediaKey)}"${alt}></capture-image>
</figure>`;
  }
  function renderTweet(tweetResult, depth, groupRefs = /* @__PURE__ */ new Map(), videos = {}) {
    const author = extractAuthor(tweetResult);
    const createdAt = tweetCreatedAt(tweetResult);
    const text = tweetText(tweetResult);
    const translation = tweetTranslation(tweetResult);
    const mediaItems = extractMedia(tweetResult);
    const authorHTML = author ? `<span class="capture-author-name">${escapeHTMLText(
      author.name
    )}</span> <span class="capture-author-handle">@${escapeHTMLText(
      author.screenName
    )}</span>` : "";
    const timeHTML = createdAt === void 0 ? "" : `<time datetime="${createdAt.toISOString()}">${escapeHTMLText(
      formatDateTime(createdAt)
    )}</time>`;
    const cleanedText = removeMediaLinks(text, mediaItems);
    const textHTML = cleanedText === "" ? "" : `<div class="capture-text">${renderText(cleanedText)}</div>`;
    const translatedHTML = translation === void 0 ? "" : `<div class="capture-text capture-text-translated"><span class="capture-translate-label">翻译（${escapeHTMLText(
      translation.sourceLanguage
    )} → ${escapeHTMLText(
      translation.destinationLanguage
    )}）</span>${renderText(translation.translation)}</div>`;
    const renderedMedia = [];
    const seenGroups = /* @__PURE__ */ new Set();
    for (const media of mediaItems) {
      const groupKey = groupRefs.get(media.mediaKey);
      if (groupKey === void 0) {
        renderedMedia.push(renderMedia(media, videos[media.mediaKey]));
      } else if (!seenGroups.has(groupKey)) {
        seenGroups.add(groupKey);
        renderedMedia.push(
          renderMedia({ ...media, mediaKey: groupKey }, videos[groupKey])
        );
      }
    }
    const mediaHTML = renderedMedia.length === 0 ? "" : `<div class="capture-media">${renderedMedia.join("")}</div>`;
    const quotedHTML = depth < MAX_QUOTED_DEPTH ? (() => {
      const quoted = quotedTweetResult(tweetResult);
      return quoted === void 0 ? "" : `<blockquote class="capture-quoted">${renderTweet(
        quoted,
        depth + 1,
        groupRefs,
        videos
      )}</blockquote>`;
    })() : "";
    return `<article class="capture-tweet">
  <header class="capture-header">
    ${authorHTML}
    <a class="capture-permalink" href="${escapeHTMLText(
      tweetURL(tweetResult)
    )}">原文</a>
    ${timeHTML}
  </header>
  ${textHTML}
  ${translatedHTML}
  ${mediaHTML}
  ${quotedHTML}
</article>`;
  }
  function escapeJSONText(text) {
    return text.replace(/<\//g, "<\\/");
  }
  function serializeJSONPretty(value) {
    return escapeJSONText(JSON.stringify(value, null, 2) ?? "null");
  }
  function prettifyResponseText(text) {
    try {
      return escapeJSONText(JSON.stringify(JSON.parse(text), null, 2) ?? "null");
    } catch {
      return escapeJSONText(text);
    }
  }
  function renderDocument(tweetResult, rawResponse, images, groupRefs = /* @__PURE__ */ new Map(), videos = {}) {
    const author = extractAuthor(tweetResult);
    const createdAt = tweetCreatedAt(tweetResult);
    const text = tweetText(tweetResult);
    const url = tweetURL(tweetResult);
    const mediaItems = extractMedia(tweetResult);
    const cleanedText = removeMediaLinks(text, mediaItems);
    const title = buildTitle(author, cleanedText);
    const imageURLs = mediaItems.map((media) => images[media.mediaKey]?.url).filter((i) => i !== void 0);
    const ldJSON = {
      "@context": "https://schema.org",
      "@type": "SocialMediaPosting",
      headline: title,
      text: cleanedText,
      url,
      author: {
        "@type": "Person",
        name: author?.name ?? "",
        ...author?.screenName ? { url: `https://x.com/${author.screenName}` } : {}
      }
    };
    if (createdAt !== void 0) {
      ldJSON["datePublished"] = createdAt.toISOString();
    }
    if (imageURLs.length > 0) {
      ldJSON["image"] = imageURLs;
    }
    const ogTags = [
      '<meta property="og:type" content="article">',
      `<meta property="og:url" content="${escapeHTMLText(url)}">`,
      `<meta property="og:title" content="${escapeHTMLText(title)}">`,
      `<meta property="og:description" content="${escapeHTMLText(
        cleanedText.slice(0, 200)
      )}">`,
      ...imageURLs[0] === void 0 ? [] : [
        `<meta property="og:image" content="${escapeHTMLText(imageURLs[0])}">`
      ]
    ].join("\n");
    return `<!DOCTYPE html>
<html lang="zh">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHTMLText(title)}</title>
${ogTags}
<script type="application/ld+json">
${serializeJSONPretty(ldJSON)}
<\/script>
<style>
body { font-family: system-ui, sans-serif; margin: 0; padding: 24px; color: #0f1419; background: #fff; line-height: 1.6; }
.capture-tweet { max-width: 600px; margin: 0 auto; }
.capture-header { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
.capture-author-name { font-weight: 700; }
.capture-author-handle { color: #536471; }
.capture-permalink { color: #1d9bf0; text-decoration: none; }
.capture-text { white-space: pre-wrap; word-break: break-word; margin: 12px 0; }
.capture-text a { color: #1d9bf0; }
.capture-media { display: flex; flex-wrap: wrap; gap: 8px; }
.capture-media-item { margin: 0; position: relative; max-width: 100%; }
.capture-media-item img { display: block; max-width: 100%; border-radius: 12px; }
.capture-media-video capture-video { display: block; }
.capture-media-video video { display: block; max-width: 100%; border-radius: 12px; background: #000; }
.capture-quoted { border-left: 4px solid #cfd9de; margin: 12px 0; padding: 0 12px; }
.capture-translate-label { display: block; margin-bottom: 8px; color: #536471; font-size: 13px; }
</style>
</head>
<body>
<main>
${renderTweet(tweetResult, 0, groupRefs, videos)}
</main>
<script type="application/json" id="twitter-capture-raw">
${prettifyResponseText(rawResponse)}
<\/script>
<script type="application/json" id="twitter-capture-images">
${serializeJSONPretty(images)}
<\/script>
<script type="application/json" id="twitter-capture-videos">
${serializeJSONPretty(videos)}
<\/script>
<script>
(() => {
  const images = JSON.parse(document.getElementById('twitter-capture-images')?.textContent ?? '{}');
  const videos = JSON.parse(document.getElementById('twitter-capture-videos')?.textContent ?? '{}');
  class CaptureImage extends HTMLElement {
    connectedCallback() {
      const ref = this.getAttribute('ref');
      const entry = ref === null ? undefined : images[ref];
      if (entry === undefined) {
        return;
      }
      const img = document.createElement('img');
      img.src = entry.data ?? entry.url;
      img.alt = this.getAttribute('alt') ?? '';
      this.append(img);
    }
  }
  customElements.define('capture-image', CaptureImage);
  class CaptureVideo extends HTMLElement {
    connectedCallback() {
      const prefix = 'capture-video-';
      if (!this.id.startsWith(prefix)) {
        return;
      }
      const entry = videos[this.id.slice(prefix.length)];
      if (entry === undefined) {
        return;
      }
      const video = document.createElement('video');
      video.src = entry.data;
      video.controls = true;
      video.autoplay = true;
      video.playsInline = true;
      video.preload = 'metadata';
      const label = this.getAttribute('aria-label');
      if (label !== null) {
        video.setAttribute('aria-label', label);
      }
      if (entry.type === 'animated_gif') {
        video.loop = true;
        video.muted = true;
      }
      this.append(video);
    }
  }
  customElements.define('capture-video', CaptureVideo);
})();
<\/script>
</body>
</html>`;
  }

  // src/x.com/capture.user.ts
  var pageWindow = unsafeWindow;
  function exportToPage(fn) {
    const exportFn = globalThis.exportFunction;
    return exportFn === void 0 ? fn : exportFn(fn, pageWindow);
  }
  var LOG_PREFIX = "[X capture]";
  function captureLog(...args) {
    console.log(LOG_PREFIX, ...args);
  }
  var CAPTURE_TIMEOUT_MS = 1e4;
  var HINT_AUTO_DISMISS_MS = 8e3;
  var VIDEO_CAPTURE_POLL_MS = 250;
  var currentTweetId;
  var capturedTweetId;
  var captureRun = 0;
  var captureTimer;
  function onURLChange() {
    const tweetId = matchTweetId(location.pathname);
    if (tweetId === currentTweetId) {
      return;
    }
    currentTweetId = tweetId;
    captureRun += 1;
    capturedTweetId = void 0;
    clearCaptureTimer();
    resetVideoResources();
    if (tweetId === void 0) {
      captureLog("离开推文详情页", location.pathname);
      return;
    }
    captureLog("进入推文详情页，等待捕获", tweetId, location.pathname);
    captureTimer = window.setTimeout(() => {
      captureTimer = void 0;
      showCaptureHint();
    }, CAPTURE_TIMEOUT_MS);
  }
  function clearCaptureTimer() {
    if (captureTimer !== void 0) {
      window.clearTimeout(captureTimer);
      captureTimer = void 0;
    }
  }
  var videoResources = {
    playlists: /* @__PURE__ */ new Map(),
    media: /* @__PURE__ */ new Map(),
    failures: /* @__PURE__ */ new Map()
  };
  var videoScopes = /* @__PURE__ */ new Set();
  function resetVideoResources() {
    videoResources.playlists.clear();
    videoResources.media.clear();
    videoResources.failures.clear();
    videoScopes.clear();
  }
  function parseVideoResourceURL(url) {
    const key = normalizeVideoResourceURL(url);
    return key === void 0 ? void 0 : new URL(key);
  }
  function isVideoTwimgURL(url) {
    return parseVideoResourceURL(url)?.hostname === "video.twimg.com";
  }
  function videoCaptureScope(url) {
    const parsed = parseVideoResourceURL(url);
    if (parsed === void 0 || parsed.hostname !== "video.twimg.com") {
      return void 0;
    }
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (segments[0] === "amplify_video" && segments[1] !== void 0) {
      return `${parsed.origin}/amplify_video/${segments[1]}/`;
    }
    return `${parsed.origin}${parsed.pathname}`;
  }
  function armVideoScopes(mediaItems) {
    videoScopes.clear();
    for (const media of mediaItems) {
      for (const url of [media.videoUrl, media.hlsUrl]) {
        if (url === void 0) {
          continue;
        }
        const scope = videoCaptureScope(url);
        if (scope !== void 0) {
          videoScopes.add(scope);
        }
      }
    }
  }
  function isScopedVideoKey(key) {
    for (const scope of videoScopes) {
      if (scope.endsWith("/") ? key.startsWith(scope) : key === scope) {
        return true;
      }
    }
    return false;
  }
  function isScopedVideoURL(url) {
    const parsed = parseVideoResourceURL(url);
    if (parsed === void 0 || parsed.hostname !== "video.twimg.com") {
      return false;
    }
    return isScopedVideoKey(`${parsed.origin}${parsed.pathname}`);
  }
  function readXHRBody(xhr) {
    if (xhr.responseType === "" || xhr.responseType === "text") {
      return xhr.responseText;
    }
    if (xhr.responseType === "json") {
      try {
        return JSON.stringify(xhr.response);
      } catch (err) {
        console.warn(LOG_PREFIX, "无法序列化 json 响应", err);
        return void 0;
      }
    }
    captureLog("响应类型不是文本，跳过", xhr.responseType);
    return void 0;
  }
  function captureVideoXHRError(url) {
    const parsed = parseVideoResourceURL(url);
    if (parsed === void 0) {
      return;
    }
    const key = `${parsed.origin}${parsed.pathname}`;
    if (isScopedVideoKey(key)) {
      videoResources.failures.set(key, "网络请求失败");
    }
  }
  function captureVideoXHR(url, xhr) {
    const parsed = parseVideoResourceURL(url);
    if (parsed === void 0) {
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
    if (pathname.endsWith(".m3u8")) {
      if (xhr.responseType !== "" && xhr.responseType !== "text") {
        return;
      }
      const text = xhr.responseText;
      if (text.length > 0) {
        videoResources.playlists.set(key, text);
        videoResources.failures.delete(key);
      } else {
        videoResources.failures.set(key, "播放列表为空");
      }
      return;
    }
    if (xhr.responseType === "arraybuffer") {
      const response = xhr.response;
      if (response === null || typeof response.byteLength !== "number" || response.byteLength === 0) {
        videoResources.failures.set(key, "视频分片为空");
        return;
      }
      videoResources.media.set(key, new Uint8Array(response));
      videoResources.failures.delete(key);
      return;
    }
    if (xhr.responseType === "blob") {
      const response = xhr.response;
      if (response === null) {
        videoResources.failures.set(key, "视频分片为空");
        return;
      }
      void response.arrayBuffer().then((buffer) => {
        if (buffer.byteLength === 0) {
          videoResources.failures.set(key, "视频分片为空");
          return;
        }
        videoResources.media.set(key, new Uint8Array(buffer));
        videoResources.failures.delete(key);
      });
    }
  }
  function hookNetwork() {
    try {
      const originalOpen = pageWindow.XMLHttpRequest.prototype.open;
      pageWindow.XMLHttpRequest.prototype.open = exportToPage(function(method, url, ...rest) {
        const urlString = typeof url === "string" ? url : url.href;
        if (TWEET_GRAPHQL_OPERATION_PATTERN.test(urlString)) {
          this.addEventListener("load", () => {
            try {
              const body = readXHRBody(this);
              if (body !== void 0) {
                handleGraphQLResponse(urlString, body);
              }
            } catch (err) {
              console.error(LOG_PREFIX, "读取 XHR 响应失败", err);
            }
          });
        }
        if (isVideoTwimgURL(urlString)) {
          this.addEventListener("load", () => {
            captureVideoXHR(urlString, this);
          });
          this.addEventListener("error", () => {
            captureVideoXHRError(urlString);
          });
        }
        Reflect.apply(originalOpen, this, [method, url, ...rest]);
      });
      return true;
    } catch (err) {
      console.error(LOG_PREFIX, "网络挂钩安装失败", err);
      return false;
    }
  }
  function isDirectVideoURL(value) {
    const parsed = parseVideoResourceURL(value);
    return parsed !== void 0 && parsed.hostname === "video.twimg.com" && parsed.pathname.endsWith(".mp4");
  }
  function enableVideoCORS(element, source) {
    if (!isDirectVideoURL(source) || !isScopedVideoURL(source) || element.crossOrigin !== null) {
      return;
    }
    element.crossOrigin = "anonymous";
  }
  function hookVideoSources() {
    const mediaProto = pageWindow.HTMLMediaElement.prototype;
    const srcDescriptor = Object.getOwnPropertyDescriptor(mediaProto, "src");
    if (srcDescriptor?.get === void 0 || srcDescriptor.set === void 0) {
      throw new Error("无法挂钩 HTMLMediaElement.src");
    }
    const originalGet = srcDescriptor.get;
    const originalSet = srcDescriptor.set;
    Object.defineProperty(mediaProto, "src", {
      configurable: srcDescriptor.configurable,
      enumerable: srcDescriptor.enumerable,
      get: exportToPage(function() {
        return originalGet.call(this);
      }),
      set: exportToPage(function(value) {
        enableVideoCORS(this, value);
        originalSet.call(this, value);
      })
    });
    const originalSetAttribute = mediaProto.setAttribute;
    mediaProto.setAttribute = exportToPage(function(name, value) {
      if (typeof value === "string" && name.toLowerCase() === "src") {
        enableVideoCORS(this, value);
      }
      originalSetAttribute.call(this, name, value);
    });
  }
  function hookHistory() {
    try {
      const wrapHistoryMethod = (method) => {
        const original = pageWindow.history[method];
        pageWindow.history[method] = exportToPage(function(data, unused, url) {
          original.call(this, data, unused, url);
          onURLChange();
        });
      };
      wrapHistoryMethod("pushState");
      wrapHistoryMethod("replaceState");
      pageWindow.addEventListener("popstate", onURLChange);
    } catch (err) {
      console.error(LOG_PREFIX, "history 挂钩安装失败", err);
    }
  }
  function handleGraphQLResponse(url, body) {
    const expectedTweetId = currentTweetId;
    if (expectedTweetId === void 0) {
      return;
    }
    const operation = TWEET_GRAPHQL_OPERATION_PATTERN.exec(url)?.[1];
    if (operation === void 0) {
      return;
    }
    captureLog("收到推文详情响应", operation, `等待=${expectedTweetId}`);
    let data;
    try {
      data = JSON.parse(body);
    } catch (err) {
      console.warn(LOG_PREFIX, "响应不是合法 JSON", operation, err);
      return;
    }
    const tweetResult = findTweetResult(
      data,
      operation,
      expectedTweetId,
      captureLog
    );
    if (tweetResult === void 0) {
      captureLog("未找到目标推文，跳过", operation, expectedTweetId);
      return;
    }
    const tweetId = tweetIdOf(tweetResult);
    if (tweetId === capturedTweetId) {
      captureLog("已跳过（本次访问已捕获）", tweetId);
      return;
    }
    capturedTweetId = tweetId;
    armVideoScopes(collectMediaItems(tweetResult));
    clearCaptureTimer();
    captureLog("开始捕获推文", tweetId);
    const run = captureRun;
    void captureTweet(tweetResult, body, run).catch((err) => {
      console.error(LOG_PREFIX, "捕获失败", err);
      if (run === captureRun) {
        showCaptureHint("未能完整保存当前推文，未下载 HTML 文件。请稍后重试。");
      }
    });
  }
  async function fetchImage(media) {
    let data;
    try {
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
  function blobToDataURL(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.addEventListener("load", () => resolve(String(reader.result)));
      reader.addEventListener(
        "error",
        () => reject(reader.error ?? new Error("读取数据失败"))
      );
      reader.readAsDataURL(blob);
    });
  }
  function waitDelay(ms) {
    return new Promise((resolve) => {
      window.setTimeout(resolve, ms);
    });
  }
  function videoEntryType(media) {
    return media.type === "animated_gif" ? "animated_gif" : "video";
  }
  function videoPosterKey(media) {
    return normalizeVideoResourceURL(
      media.posterUrl ?? media.url.replace(/:orig$/, "")
    );
  }
  function findMediaVideoElement(media) {
    const posterKey = videoPosterKey(media);
    if (posterKey === void 0) {
      return void 0;
    }
    for (const video of Array.from(
      pageWindow.document.querySelectorAll("video")
    )) {
      if (video.poster !== "" && normalizeVideoResourceURL(video.poster) === posterKey) {
        return video;
      }
    }
    return void 0;
  }
  function isDirectElementMatch(media, video) {
    if (media.videoUrl === void 0) {
      return false;
    }
    const selectedKey = normalizeVideoResourceURL(media.videoUrl);
    return selectedKey !== void 0 && normalizeVideoResourceURL(video.currentSrc || video.src) === selectedKey;
  }
  function isFullyBuffered(video) {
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
  async function recordBufferedVideo(video) {
    if (typeof pageWindow.MediaRecorder === "undefined" || !Number.isFinite(video.duration) || video.duration <= 0) {
      throw new Error("当前浏览器无法录制直接播放的视频");
    }
    const capturable = video;
    if (typeof capturable.captureStream !== "function") {
      throw new Error("当前浏览器无法从视频元素取得录制流");
    }
    const mimeType = [
      "video/mp4",
      "video/webm;codecs=vp9",
      "video/webm;codecs=vp8",
      "video/webm"
    ].find((candidate) => pageWindow.MediaRecorder.isTypeSupported(candidate));
    if (mimeType === void 0) {
      throw new Error("当前浏览器没有可用的视频录制格式");
    }
    const previousLoop = video.loop;
    const previousTime = video.currentTime;
    const wasPaused = video.paused;
    const chunks = [];
    let ended = false;
    let stream;
    let recorder;
    let stopped;
    try {
      stream = capturable.captureStream();
      const activeRecorder = new pageWindow.MediaRecorder(stream, { mimeType });
      recorder = activeRecorder;
      stopped = new Promise((resolve) => {
        activeRecorder.addEventListener("stop", () => resolve(), { once: true });
      });
      activeRecorder.addEventListener("dataavailable", (event) => {
        if (event.data.size > 0) {
          chunks.push(event.data);
        }
      });
      const reachedEnd = new Promise((resolve) => {
        video.addEventListener(
          "ended",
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
      await Promise.race([reachedEnd, waitDelay(video.duration * 1e3 + 5e3)]);
    } finally {
      if (recorder !== void 0 && recorder.state !== "inactive") {
        recorder.stop();
        if (stopped !== void 0) {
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
      throw new Error("视频录制未完成");
    }
    return new Blob(chunks, { type: mimeType });
  }
  function partsToDataURL(parts, mimeType) {
    const buffers = parts.map((part) => {
      const buffer = new ArrayBuffer(part.byteLength);
      new Uint8Array(buffer).set(part);
      return buffer;
    });
    return blobToDataURL(new Blob(buffers, { type: mimeType }));
  }
  async function captureVideoEntry(media) {
    const assembled = assembleCapturedVideo(media, videoResources);
    if (assembled !== void 0) {
      const entry2 = {
        type: videoEntryType(media),
        data: await partsToDataURL(assembled.parts, assembled.mimeType)
      };
      captureLog(
        "已取得视频数据",
        media.mediaKey,
        assembled.parts.reduce((sum, part) => sum + part.byteLength, 0),
        "字节"
      );
      return entry2;
    }
    if (media.videoUrl === void 0) {
      return void 0;
    }
    const video = findMediaVideoElement(media);
    if (video === void 0) {
      return void 0;
    }
    const directMatch = isDirectElementMatch(media, video);
    if (directMatch && video.error !== null) {
      throw new Error(`页面视频加载失败（错误码 ${video.error.code}）`);
    }
    if (!directMatch || !isFullyBuffered(video)) {
      return void 0;
    }
    captureLog(
      "从页面缓冲录制视频",
      media.mediaKey,
      `${video.duration.toFixed(1)}s`
    );
    const blob = await recordBufferedVideo(video);
    const entry = {
      type: videoEntryType(media),
      data: await blobToDataURL(blob)
    };
    captureLog("已录制视频", media.mediaKey, blob.size, "字节", blob.type);
    return entry;
  }
  async function captureVideoEntries(mediaItems, isActive) {
    const videoCount = mediaItems.filter(hasVideoSource).length;
    if (videoCount === 0) {
      return {};
    }
    captureLog("等待页面加载视频数据", videoCount, "个");
    return waitForVideoEntries(mediaItems, {
      attempt: captureVideoEntry,
      wait: () => waitDelay(VIDEO_CAPTURE_POLL_MS),
      isActive
    });
  }
  function loadImage(src) {
    return new Promise((resolve) => {
      const img = new Image();
      img.addEventListener("load", () => resolve(img));
      img.addEventListener("error", () => resolve(void 0));
      img.src = src;
    });
  }
  function verifySeams(context, layout) {
    for (let i = 0; i < layout.places.length - 1; i += 1) {
      const prev = layout.places[i];
      const next = layout.places[i + 1];
      let between;
      let prevWithin;
      let nextWithin;
      if (layout.direction === "horizontal") {
        const strip = (x) => context.getImageData(x, 0, 1, layout.height).data;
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
        const strip = (y) => context.getImageData(0, y, layout.width, 1).data;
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
          "分片边缘不连续，判定非同一张图的分片",
          `between=${between.toFixed(1)}`,
          `within=${within.toFixed(1)}`
        );
        return false;
      }
    }
    return true;
  }
  function canvasToDataURL(canvas) {
    const avif = canvas.toDataURL("image/avif", 0.9);
    if (avif.startsWith("data:image/avif")) {
      return avif;
    }
    const webp = canvas.toDataURL("image/webp", 0.9);
    if (webp.startsWith("data:image/webp")) {
      return webp;
    }
    return canvas.toDataURL("image/jpeg", 0.9);
  }
  async function stitchPanorama(group, images) {
    const layout = panoramaLayout(group);
    if (layout === void 0) {
      return void 0;
    }
    const canvas = document.createElement("canvas");
    canvas.width = layout.width;
    canvas.height = layout.height;
    const context = canvas.getContext("2d");
    if (context === null) {
      return void 0;
    }
    const loaded = await Promise.all(
      group.map((item) => {
        const entry = images[item.mediaKey];
        const src = entry === void 0 ? void 0 : entry.data ?? entry.url;
        return src === void 0 ? Promise.resolve(void 0) : loadImage(src);
      })
    );
    if (loaded.some((img) => img === void 0)) {
      return void 0;
    }
    for (let i = 0; i < loaded.length; i += 1) {
      const place = layout.places[i];
      context.drawImage(loaded[i], place.x, place.y, place.width, place.height);
    }
    if (!verifySeams(context, layout)) {
      return void 0;
    }
    return canvasToDataURL(canvas);
  }
  function makeFilename(tweetResult) {
    const tweetId = tweetIdOf(tweetResult) ?? "";
    const createdAt = tweetCreatedAt(tweetResult);
    const date = createdAt === void 0 ? "" : ` ${formatUTCDate(createdAt)}`;
    const title = document.title.replace(/[\\/:*?"<>|]/g, "_").trim();
    return `${tweetId} ${title}${date}.html`;
  }
  async function captureTweet(tweetResult, rawResponse, run) {
    const isActive = () => run === captureRun;
    const mediaItems = collectMediaItems(tweetResult);
    captureLog("抓取媒体图片", mediaItems.length, "张");
    const images = {};
    const [videos] = await Promise.all([
      captureVideoEntries(mediaItems, isActive),
      Promise.all(
        mediaItems.map(async (media) => {
          images[media.mediaKey] = await fetchImage(media);
        })
      )
    ]);
    if (videos === void 0 || !isActive()) {
      captureLog("推文已切换，取消本次保存");
      return;
    }
    const groups = groupSlicedMedia(mediaItems);
    const groupRefs = /* @__PURE__ */ new Map();
    for (const group of groups) {
      const groupKey = group[0]?.displayUrl;
      if (groupKey === void 0) {
        continue;
      }
      const stitched = await stitchPanorama(group, images);
      if (stitched === void 0) {
        captureLog("分片拼接失败，保留原分片", groupKey);
        continue;
      }
      for (const item of group) {
        groupRefs.set(item.mediaKey, groupKey);
      }
      images[groupKey] = { data: stitched };
      captureLog("已拼合分片全景图", groupKey);
    }
    if (!isActive()) {
      captureLog("推文已切换，取消本次保存");
      return;
    }
    const html = renderDocument(
      tweetResult,
      rawResponse,
      images,
      groupRefs,
      videos
    );
    captureLog("生成 HTML", `${html.length} 字节`);
    const filename = makeFilename(tweetResult);
    downloadFile(new Blob([html], { type: "text/html" }), filename);
    const tweetId = tweetIdOf(tweetResult) ?? "";
    captureLog("已保存为 HTML", tweetId, filename);
  }
  function showCaptureHint(message = "未能捕获到推文数据（可能内容受限或加载超时）") {
    captureLog("显示页面提示", message, location.pathname);
    const hint = document.createElement("div");
    hint.textContent = message;
    Object.assign(hint.style, {
      position: "fixed",
      top: "16px",
      right: "16px",
      zIndex: "2147483647",
      padding: "10px 14px",
      background: "rgba(15, 20, 25, 0.9)",
      color: "#fff",
      borderRadius: "8px",
      fontSize: "14px",
      boxShadow: "0 2px 12px rgba(0, 0, 0, 0.3)",
      cursor: "pointer"
    });
    hint.addEventListener("click", () => hint.remove());
    document.documentElement.append(hint);
    window.setTimeout(() => hint.remove(), HINT_AUTO_DISMISS_MS);
  }
  var xhrHooked = hookNetwork();
  hookVideoSources();
  hookHistory();
  onURLChange();
  captureLog(
    "脚本已启动",
    location.href,
    `xhr=${xhrHooked ? "已挂钩" : "未挂钩"}`,
    "video=已挂钩"
  );
})();
