/**
 * 判断动态自身的正文是否为「开奖结果」公示。
 *
 * 开奖结果使用固定模板文案：「恭喜 @… 等 N 位同学中奖，已私信通知，详情请点击抽奖查看。」
 * 抽奖动态本身只带互动抽奖标记、不含该模板，因此不会被误判。
 */
export default function matchLotteryResult(text: string): boolean {
  const normalized = text.replace(/\s+/g, '');
  return (
    /等\d+位同学中奖/.test(normalized) && normalized.includes('已私信通知')
  );
}
