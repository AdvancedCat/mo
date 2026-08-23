/**
 * 工具输出的共享截断（M3 决策：工具内部截断单实现）。
 *
 * 模式沿用 M2 kickoff §7：超限保留头尾各半——banner/路径线索在头部，
 * 错误与结论在尾部；中间用 omitted 标注；头部文案「教模型下一步怎么办」
 * （hint 由调用方给具体建议——错误消息就是给模型的接口文档）。
 *
 * 边界（验证三律 3 的刻意收窄）：本函数只服务**工具内部**的第一道截断
 * （bash 16k、grep/glob 各自上限）；loop 层作用于所有 tool/result 的 32k
 * 兜底截断是第二道防线，语义不同，保持独立实现（见 M3 kickoff §2）。
 */

/**
 * 头尾各半截断；不超过 maxChars 原样返回。
 * @param label 截断主体的名词（如 "output" / "result"），用于面向模型的前缀文案
 * @param hint  教模型如何收窄的具体建议（如 "narrow the pattern / path / head_limit"）
 */
export function truncateMiddle(text: string, maxChars: number, label: string, hint: string): string {
  if (text.length <= maxChars) return text;
  const half = Math.floor(maxChars / 2);
  const total = text.length;
  return (
    `[${label} truncated: showing the FIRST ${half} and the LAST ${half} of ${total} characters. ${hint}]\n` +
    `${text.slice(0, half)}\n…[${total - maxChars} characters omitted]…\n${text.slice(total - half)}`
  );
}
