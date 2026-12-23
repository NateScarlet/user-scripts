/**
 * run javascript in content scope using `window.eval`
 * https://wiki.greasespot.net/Content_Script_Injection
 * only palin data can be returned.
 */
export default function evalInContentScope(javascript: string): unknown {
  try {
    return JSON.parse(
      // 需要在页面 content scope 中执行，不能用普通函数替代
      // oxlint-disable-next-line no-eval
      window.eval(`JSON.stringify(eval(${JSON.stringify(javascript)}))`)
    );
  } catch (err) {
    return err;
  }
}
