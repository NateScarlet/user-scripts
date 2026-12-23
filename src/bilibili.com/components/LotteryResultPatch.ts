import setHTMLElementDisplayHidden from '@/utils/setHTMLElementDisplayHidden';
import dynamicSettings from '../models/dynamicSettings';
import matchLotteryResult from '../utils/matchLotteryResult';

/**
 * 隐藏动态列表中的「开奖结果」动态。
 *
 * 开奖结果 = 动态自身正文匹配开奖模板；抽奖动态本身与纯转发不含该模板，不受影响。
 */
const render = () => {
  const block = dynamicSettings.blockLotteryResult;
  document.querySelectorAll<HTMLElement>('.bili-dyn-item').forEach((item) => {
    const ownText =
      item.querySelector('.bili-dyn-content__forw__desc[data-orig="0"]')
        ?.textContent ?? '';
    const container = item.closest<HTMLElement>('.bili-dyn-list__item') ?? item;
    setHTMLElementDisplayHidden(
      container,
      block && matchLotteryResult(ownText)
    );
  });
};

// 设置变化时立即重新应用，不依赖页面后续的 DOM 变更。
// 模块级订阅保证每个页面只注册一次（patch 本身无实例状态）。
dynamicSettings.subscribe(render);

export default class LotteryResultPatch {
  public readonly render = render;
}
