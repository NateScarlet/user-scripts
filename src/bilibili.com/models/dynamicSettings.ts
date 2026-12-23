import GMValue from '@/utils/GMValue';
import type { Readable } from 'svelte/store';

interface DynamicSettingsValue {
  /** 屏蔽开奖结果动态 */
  blockLotteryResult?: boolean;
}

class DynamicSettingsModel implements Readable<
  DynamicSettingsValue | undefined
> {
  private readonly value = new GMValue<DynamicSettingsValue>(
    'dynamicSettings@ae526ab3-f4b3-4906-bdfb-4cbae0c32255',
    () => ({})
  );

  public readonly subscribe: Readable<
    DynamicSettingsValue | undefined
  >['subscribe'] = (run) => {
    return this.value.subscribe(run);
  };

  get blockLotteryResult() {
    return this.value.get().blockLotteryResult ?? false;
  }

  set blockLotteryResult(v) {
    this.value.set({
      ...this.value.get(),
      blockLotteryResult: v || undefined,
    });
  }
}

const dynamicSettings = new DynamicSettingsModel();
export default dynamicSettings;
