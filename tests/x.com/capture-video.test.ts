import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assembleCapturedVideo,
  extractMedia,
  groupSlicedMedia,
  normalizeVideoResourceURL,
  renderDocument,
  waitForVideoEntries,
} from '../../src/x.com/capture-lib.ts';
import type {
  CapturedVideoResources,
  MediaItem,
  VideoEntry,
} from '../../src/x.com/capture-lib.ts';

const VIDEO_MP4 =
  'https://video.twimg.com/amplify_video/2130716775490756608/vid/avc1/950x830/1z8ndFWWSDhqTSIK.mp4?tag=29';
const VIDEO_HLS =
  'https://video.twimg.com/amplify_video/2130716775490756608/pl/QSnNIUAVhOYGFTF5.m3u8?tag=29';
const VIDEO_POSTER =
  'https://pbs.twimg.com/amplify_video_thumb/2130716775490756608/img/e3srpa-AaJahS_Va.jpg';
const VIDEO_KEY = '7_2130716775490756608';
const GIF_MP4 = 'https://video.twimg.com/tweet_video/HZHhLkNXQAA9MCk.mp4';
const GIF_POSTER =
  'https://pbs.twimg.com/tweet_video_thumb/HZHhLkNXQAA9MCk.jpg';
const GIF_KEY = '16_2130716914465042700';

const HLS_MEDIA_URL =
  'https://video.twimg.com/amplify_video/2130716775490756608/pl/avc1/950x830/qWYiSrtNHL1lOCqp.m3u8';
const HLS_LOW_MEDIA_URL =
  'https://video.twimg.com/amplify_video/2130716775490756608/pl/avc1/308x270/low.m3u8';
const HLS_INIT_URL =
  'https://video.twimg.com/amplify_video/2130716775490756608/vid/avc1/0/0/950x830/lnbqd6a22an-P-r7.mp4';
const HLS_SEG1_URL =
  'https://video.twimg.com/amplify_video/2130716775490756608/vid/avc1/0/3000/950x830/ChlQMck4EocjjxCj.m4s';
const HLS_SEG2_URL =
  'https://video.twimg.com/amplify_video/2130716775490756608/vid/avc1/3000/5000/950x830/W2_XGGhaq3elF9wV.m4s';
const HLS_MASTER_TEXT = [
  '#EXTM3U',
  '#EXT-X-STREAM-INF:BANDWIDTH=100000,RESOLUTION=308x270',
  '/amplify_video/2130716775490756608/pl/avc1/308x270/low.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=383555,RESOLUTION=950x830',
  'avc1/950x830/qWYiSrtNHL1lOCqp.m3u8',
].join('\n');
const HLS_MEDIA_TEXT = [
  '#EXTM3U',
  '#EXT-X-MAP:URI="/amplify_video/2130716775490756608/vid/avc1/0/0/950x830/lnbqd6a22an-P-r7.mp4"',
  '#EXTINF:3.000,',
  '/amplify_video/2130716775490756608/vid/avc1/0/3000/950x830/ChlQMck4EocjjxCj.m4s',
  '#EXTINF:2.000,',
  '/amplify_video/2130716775490756608/vid/avc1/3000/5000/950x830/W2_XGGhaq3elF9wV.m4s',
  '#EXT-X-ENDLIST',
].join('\n');

function tweetWithMedia(
  media: Record<string, unknown>[]
): Record<string, unknown> {
  return {
    __typename: 'Tweet',
    rest_id: '100',
    legacy: {
      full_text: 'video',
      id_str: '100',
      extended_entities: { media },
    },
  };
}

function videoMedia(overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    mediaKey: VIDEO_KEY,
    url: VIDEO_POSTER + ':orig',
    posterUrl: VIDEO_POSTER,
    type: 'video',
    videoUrl: VIDEO_MP4,
    hlsUrl: VIDEO_HLS,
    ...overrides,
  };
}

function videoGraphQLMedia(): Record<string, unknown> {
  return {
    media_key: VIDEO_KEY,
    media_url_https: VIDEO_POSTER,
    type: 'video',
    ext_alt_text: '演示 <视频>',
    original_info: { width: 950, height: 830 },
    video_info: {
      variants: [
        { content_type: 'application/x-mpegURL', bitrate: 0, url: VIDEO_HLS },
        {
          content_type: 'video/mp4',
          bitrate: 256000,
          url: 'https://video.twimg.com/amplify_video/2130716775490756608/vid/avc1/308x270/ytM0AgybDG6xKNJa.mp4?tag=29',
        },
        { content_type: 'video/mp4', bitrate: 10368000, url: VIDEO_MP4 },
        {
          content_type: 'video/mp4',
          bitrate: 832000,
          url: 'https://video.twimg.com/amplify_video/2130716775490756608/vid/avc1/412x360/Bo_SYcSCeg0Kw5ps.mp4?tag=29',
        },
      ],
    },
  };
}

function gifGraphQLMedia(): Record<string, unknown> {
  return {
    media_key: GIF_KEY,
    media_url_https: GIF_POSTER,
    type: 'animated_gif',
    video_info: {
      variants: [{ content_type: 'video/mp4', bitrate: 0, url: GIF_MP4 }],
    },
  };
}

function hlsResources(mediaText = HLS_MEDIA_TEXT): CapturedVideoResources {
  const playlists = new Map<string, string>();
  playlists.set(normalizeVideoResourceURL(VIDEO_HLS)!, HLS_MASTER_TEXT);
  playlists.set(normalizeVideoResourceURL(HLS_MEDIA_URL)!, mediaText);
  playlists.set(normalizeVideoResourceURL(HLS_LOW_MEDIA_URL)!, '#EXTM3U\n');
  const media = new Map<string, Uint8Array>();
  media.set(normalizeVideoResourceURL(HLS_INIT_URL)!, new Uint8Array([1]));
  media.set(normalizeVideoResourceURL(HLS_SEG1_URL)!, new Uint8Array([2, 3]));
  media.set(normalizeVideoResourceURL(HLS_SEG2_URL)!, new Uint8Array([4]));
  return { playlists, media };
}

test('视频/GIF 从变体中选取最高 bitrate 的 mp4，并保留 HLS 地址', () => {
  const videoMediaFixture = {
    ...videoGraphQLMedia(),
    video_info: {
      variants: [
        {
          content_type: 'application/x-mpegURL',
          bitrate: 99999999,
          url: VIDEO_HLS,
        },
        {
          content_type: 'video/mp4',
          url: 'https://video.twimg.com/amplify_video/2130716775490756608/vid/avc1/no-bitrate.mp4',
        },
        {
          content_type: 'video/mp4',
          bitrate: 256000,
          url: 'https://video.twimg.com/amplify_video/2130716775490756608/vid/avc1/308x270/ytM0AgybDG6xKNJa.mp4?tag=29',
        },
        { content_type: 'video/mp4', bitrate: 10368000, url: VIDEO_MP4 },
      ],
    },
  };
  const media = extractMedia(
    tweetWithMedia([videoMediaFixture, gifGraphQLMedia()])
  );
  assert.equal(media.length, 2);
  assert.equal(media[0]!.videoUrl, VIDEO_MP4);
  assert.equal(media[0]!.hlsUrl, VIDEO_HLS);
  assert.equal(media[0]!.posterUrl, VIDEO_POSTER);
  assert.equal(media[0]!.url, VIDEO_POSTER + ':orig');
  assert.equal(media[1]!.videoUrl, GIF_MP4);
  assert.equal(media[1]!.hlsUrl, undefined);
  assert.equal(media[1]!.posterUrl, GIF_POSTER);
  assert.equal(media[1]!.type, 'animated_gif');
});

test('视频资源 URL 归一化忽略查询串与片段', () => {
  assert.equal(
    normalizeVideoResourceURL(VIDEO_HLS),
    'https://video.twimg.com/amplify_video/2130716775490756608/pl/QSnNIUAVhOYGFTF5.m3u8'
  );
  assert.equal(
    normalizeVideoResourceURL(VIDEO_MP4 + '#fragment'),
    'https://video.twimg.com/amplify_video/2130716775490756608/vid/avc1/950x830/1z8ndFWWSDhqTSIK.mp4'
  );
  assert.equal(normalizeVideoResourceURL('blob:https://x.com/uuid'), undefined);
  assert.equal(normalizeVideoResourceURL('not a url'), undefined);
});

test('视频媒体不参与分片全景图分组', () => {
  const a = videoMedia();
  const b = videoMedia({
    mediaKey: '7_2130716775490756609',
    displayUrl: 'pic.x.com/video',
    width: 950,
    height: 830,
  });
  assert.equal(
    groupSlicedMedia([
      { ...a, displayUrl: 'pic.x.com/video', width: 950, height: 830 },
      b,
    ]).length,
    0
  );
});

test('视频组装优先复用已捕获的最高码率 mp4 字节', () => {
  const high = new Uint8Array([1, 2, 3]);
  const resources: CapturedVideoResources = {
    playlists: new Map([[normalizeVideoResourceURL(VIDEO_HLS)!, 'invalid']]),
    media: new Map([
      [normalizeVideoResourceURL(VIDEO_MP4)!, high],
      [
        normalizeVideoResourceURL(
          'https://video.twimg.com/amplify_video/2130716775490756608/vid/avc1/308x270/ytM0AgybDG6xKNJa.mp4?tag=29'
        )!,
        new Uint8Array([9]),
      ],
    ]),
  };
  const assembled = assembleCapturedVideo(videoMedia(), resources);
  assert.ok(assembled);
  assert.equal(assembled.mimeType, 'video/mp4');
  assert.deepEqual(assembled.parts, [high]);
});

test('没有完整 mp4 时按最高 BANDWIDTH 的 HLS 变体拼装初始化段与分片', () => {
  const resources = hlsResources();
  const assembled = assembleCapturedVideo(videoMedia(), resources);
  assert.ok(assembled);
  assert.equal(assembled.mimeType, 'video/mp4');
  assert.deepEqual(assembled.parts, [
    new Uint8Array([1]),
    new Uint8Array([2, 3]),
    new Uint8Array([4]),
  ]);
});

test('最高 BANDWIDTH 的 HLS 变体数据不可用时不会降级成低码率', () => {
  const resources = hlsResources();
  const playlists = new Map(resources.playlists);
  playlists.delete(normalizeVideoResourceURL(HLS_MEDIA_URL)!);
  assert.equal(
    assembleCapturedVideo(videoMedia(), { ...resources, playlists }),
    undefined
  );
});

test('HLS 分片不完整时继续等待，不是点播播放列表时直接报错', () => {
  const resources = hlsResources();
  const media = new Map(resources.media);
  media.delete(normalizeVideoResourceURL(HLS_SEG2_URL)!);
  assert.equal(
    assembleCapturedVideo(videoMedia(), { ...resources, media }),
    undefined
  );
  const liveResources = hlsResources(
    HLS_MEDIA_TEXT.replace('\n#EXT-X-ENDLIST', '')
  );
  assert.throws(
    () => assembleCapturedVideo(videoMedia(), liveResources),
    /不是可保存的点播视频/
  );
});

test('已明确失败的必需视频资源不会被无限等待，直接报错', () => {
  const resources = hlsResources();
  const media = new Map(resources.media);
  media.delete(normalizeVideoResourceURL(HLS_SEG2_URL)!);
  const failures = new Map([
    [normalizeVideoResourceURL(HLS_SEG2_URL)!, 'HTTP 404'],
  ]);
  assert.throws(
    () =>
      assembleCapturedVideo(videoMedia(), {
        ...resources,
        media,
        failures,
      }),
    /视频分片不可用: HTTP 404/
  );
  const mp4Failures = new Map([
    [normalizeVideoResourceURL(VIDEO_MP4)!, 'HTTP 403'],
  ]);
  assert.throws(
    () =>
      assembleCapturedVideo(videoMedia({ hlsUrl: undefined }), {
        playlists: new Map(),
        media: new Map(),
        failures: mp4Failures,
      }),
    /视频资源不可用: HTTP 403/
  );
});

test('有视频数据的媒体渲染为内嵌 capture-video', () => {
  const data = 'data:video/mp4;base64,AAAA';
  const html = renderDocument(
    tweetWithMedia([videoGraphQLMedia()]),
    '{}',
    {
      [VIDEO_KEY]: {
        url: VIDEO_POSTER + ':orig',
        data: 'data:image/jpeg;base64,/9j/',
      },
    },
    new Map(),
    { [VIDEO_KEY]: { type: 'video', data } }
  );
  assert.ok(
    html.includes(
      '<capture-video id="capture-video-' +
        VIDEO_KEY +
        '" aria-label="演示 &lt;视频&gt;"></capture-video>'
    )
  );
  assert.equal(html.includes('<capture-image ref="' + VIDEO_KEY + '"'), false);
  assert.equal(
    html.includes('<figcaption class="capture-media-marker">视频</figcaption>'),
    false
  );
  assert.equal(html.includes(VIDEO_MP4), false, '可见层不引用视频直链');
  const videosMatch = html.match(
    /<script type="application\/json" id="twitter-capture-videos">\n([\s\S]*?)\n<\/script>/
  );
  assert.ok(videosMatch);
  assert.deepEqual(JSON.parse(videosMatch[1]!), {
    [VIDEO_KEY]: { type: 'video', data },
  });
  assert.ok(
    html.includes("customElements.define('capture-video', CaptureVideo)")
  );
  assert.ok(html.includes('class CaptureVideo extends HTMLElement'));
  assert.ok(html.includes('video.controls = true'));
  assert.ok(html.includes("entry.type === 'animated_gif'"));
  assert.ok(html.includes('video.autoplay = true'));
  assert.ok(html.includes('video.loop = true'));
  assert.ok(html.includes('video.muted = true'));
  const autoplayIndex = html.indexOf('video.autoplay = true');
  const gifBranchIndex = html.indexOf("if (entry.type === 'animated_gif')");
  assert.ok(
    autoplayIndex !== -1 &&
      gifBranchIndex !== -1 &&
      autoplayIndex < gifBranchIndex,
    '普通视频也要自动播放'
  );
});

test('animated_gif 内嵌后仍按 GIF 方式自动循环播放', () => {
  const data = 'data:video/webm;base64,AAAA';
  const gifKey = GIF_KEY;
  const html = renderDocument(
    tweetWithMedia([gifGraphQLMedia()]),
    '{}',
    { [gifKey]: { url: GIF_POSTER + ':orig' } },
    new Map(),
    { [gifKey]: { type: 'animated_gif', data } }
  );
  assert.ok(
    html.includes(
      '<capture-video id="capture-video-' + gifKey + '"></capture-video>'
    )
  );
  assert.equal(html.includes(GIF_MP4), false);
  const videosMatch = html.match(
    /<script type="application\/json" id="twitter-capture-videos">\n([\s\S]*?)\n<\/script>/
  );
  assert.ok(videosMatch);
  assert.deepEqual(JSON.parse(videosMatch[1]!), {
    [gifKey]: { type: 'animated_gif', data },
  });
});

test('视频/GIF 缺少内嵌视频数据时拒绝渲染，不生成缺少视频的页面', () => {
  assert.throws(
    () =>
      renderDocument(tweetWithMedia([videoGraphQLMedia()]), '{}', {
        [VIDEO_KEY]: {
          url: VIDEO_POSTER + ':orig',
          data: 'data:image/jpeg;base64,/9j/',
        },
      }),
    /缺少内嵌视频数据/
  );
  assert.throws(
    () =>
      renderDocument(tweetWithMedia([gifGraphQLMedia()]), '{}', {
        [GIF_KEY]: { url: GIF_POSTER + ':orig' },
      }),
    /缺少内嵌视频数据/
  );
});

test('视频数据晚到时继续等待，取得全部视频后才返回', async () => {
  const secondKey = '7_second';
  let ready = false;
  let waitCount = 0;
  const entries = await waitForVideoEntries(
    [videoMedia(), videoMedia({ mediaKey: secondKey })],
    {
      attempt: async (media): Promise<VideoEntry | undefined> => {
        if (!ready) {
          return undefined;
        }
        return {
          type: 'video',
          data: `data:video/mp4;base64,${media.mediaKey}`,
        };
      },
      wait: async () => {
        waitCount += 1;
        ready = true;
      },
      isActive: () => true,
    }
  );
  assert.ok(entries);
  assert.equal(waitCount, 1);
  assert.deepEqual(entries, {
    [VIDEO_KEY]: {
      type: 'video',
      data: `data:video/mp4;base64,${VIDEO_KEY}`,
    },
    [secondKey]: {
      type: 'video',
      data: `data:video/mp4;base64,${secondKey}`,
    },
  });
});

test('等待视频时捕获尝试失败会直接报错，不静默返回缺失结果', async () => {
  await assert.rejects(
    waitForVideoEntries([videoMedia()], {
      attempt: async () => {
        throw new Error('录制失败');
      },
      wait: async () => {},
      isActive: () => true,
    }),
    /录制失败/
  );
});

test('捕获会话失效时等待器返回 undefined，不再继续保存', async () => {
  let active = true;
  const entries = await waitForVideoEntries([videoMedia()], {
    attempt: async () => undefined,
    wait: async () => {
      active = false;
    },
    isActive: () => active,
  });
  assert.equal(entries, undefined);
});
