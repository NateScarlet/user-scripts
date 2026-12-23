import { test } from 'node:test';
import assert from 'node:assert/strict';
import matchLotteryResult from '../../src/bilibili.com/utils/matchLotteryResult.ts';

// 开奖结果正文模板来自真实动态样本（已匿名化）
const winnerText =
  ' 恭喜 @用户A @用户B @用户C 等10位同学中奖，已私信通知，详情请点击抽奖查看。 ';

test('matches the winner announcement template', () => {
  assert.equal(matchLotteryResult(winnerText), true);
});

test('matches a different winner count', () => {
  assert.equal(
    matchLotteryResult(
      '恭喜 @用户A 等5位同学中奖，已私信通知，详情请点击抽奖查看。'
    ),
    true
  );
});

test('matches without @ mentions', () => {
  assert.equal(
    matchLotteryResult('恭喜等10位同学中奖，已私信通知，详情请点击抽奖查看。'),
    true
  );
});

test('matches when the template is prefixed with extra text', () => {
  assert.equal(
    matchLotteryResult(
      '【开奖】恭喜 @用户A 等10位同学中奖，已私信通知，详情请点击抽奖查看。'
    ),
    true
  );
});

test('ignores whitespace differences', () => {
  assert.equal(
    matchLotteryResult(
      '恭喜\n@用户A\n等10位同学中奖，\n已私信通知，详情请点击抽奖查看。'
    ),
    true
  );
});

test('does not match the lottery dynamic itself', () => {
  assert.equal(
    matchLotteryResult(
      '关注@明日方舟终末地 并转发此动态，我们将于12月23日抽取10位管理员送出奖品。'
    ),
    false
  );
});

test('does not match the lottery rich text marker alone', () => {
  assert.equal(matchLotteryResult('互动抽奖'), false);
});

test('does not match an empty forward comment', () => {
  assert.equal(matchLotteryResult(''), false);
});

test('does not match a partial winner phrase', () => {
  assert.equal(matchLotteryResult('恭喜中奖'), false);
  assert.equal(matchLotteryResult('等10位同学中奖'), false);
});
