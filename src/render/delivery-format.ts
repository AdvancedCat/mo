/**
 * 子任务交付与主会话截断的渲染文案与图标格式化（ADR-0002 / ADR-0011）。
 *
 * 所有终端图标（✓ / ⚠ / ✗）与面向用户的中文提示均收敛在 render 层；
 * 主回合分类直接复用 src/core/delivery.ts 的纯分类器（验证三律 3：同一语义只有一个实现）。
 */
import { classifyTerminalAssistant } from "../core/delivery.ts";
import type { AssistantMessageData, SubagentEndData, TurnEndReason } from "../core/types.ts";

export interface SubagentDisplayInfo {
  icon: "✓" | "⚠" | "✗";
  label: string;
  nextStep?: string;
}

export interface TurnNotice {
  level: "warn";
  text: string;
}

/**
 * 统一格式化子任务交付摘要与下一步建议（供 CLI / TUI / 恢复横幅共享）。
 * 旧 v1 事件缺少 delivery 字段时返回 null，由调用方保留兼容展示、不臆测状态。
 */
export function describeSubagentDelivery(data: SubagentEndData): SubagentDisplayInfo | null {
  if (data.delivery === undefined) return null;

  switch (data.delivery) {
    case "complete":
      return {
        icon: "✓",
        label: data.summaryTruncated === true ? "完整交付（摘要已裁剪）" : "完整交付",
      };
    case "partial":
      return {
        icon: "⚠",
        label: `部分输出（达到输出上限 ${data.terminalStopReason ?? "max_tokens"}）`,
        nextStep: "结果不完整，请先核查已执行操作，再按需收窄范围继续",
      };
    case "empty":
      if (data.terminalStopReason === "max_tokens") {
        return {
          icon: "✗",
          label: "未生成正文（达到输出上限 max_tokens）",
          nextStep: "请先核查已执行操作，再收窄任务重派",
        };
      }
      return {
        icon: "✗",
        label: `未生成正文（正常停止 ${data.terminalStopReason ?? "end_turn"}）`,
        nextStep: "可明确要求输出最终报告后重派",
      };
    case "failed":
      if (data.terminalStopReason === "tool_use") {
        return {
          icon: "✗",
          label: "执行失败（协议异常：stop_reason=tool_use 但无工具调用块）",
          nextStep: "请检查子 trace 后收窄任务重派",
        };
      }
      if (data.reason === "max-iterations") {
        return {
          icon: "✗",
          label: "执行失败（达到迭代上限 max-iterations）",
          nextStep: "请拆分或收窄任务后重派",
        };
      }
      if (data.reason === "aborted") {
        return {
          icon: "✗",
          label: "执行失败（已取消 aborted）",
          nextStep: "请先核查已执行操作，按需重新派发",
        };
      }
      return {
        icon: "✗",
        label: `执行失败（${data.reason}）`,
        nextStep: "请检查子 trace 与错误原因后重派",
      };
  }
}

/**
 * 主会话回合结束时的截断/空答展示提示（复用同一分类器，不改 loop.ts 与 -p 退出码）。
 * 仅在 reason === "completed" 时检查末条响应是否截断或无正文。
 */
export function describeMainTurnNotice(
  reason: TurnEndReason,
  lastAssistant: AssistantMessageData | undefined,
): TurnNotice | null {
  if (reason !== "completed" || lastAssistant === undefined) return null;
  const classified = classifyTerminalAssistant(reason, lastAssistant);
  if (classified.delivery === "complete") return null;
  if (classified.delivery === "partial") {
    return {
      level: "warn",
      text: "⚠ 本回合达到输出上限（max_tokens），回答可能不完整；可继续追问或收窄范围",
    };
  }
  if (classified.delivery === "empty" && classified.terminalStopReason === "max_tokens") {
    return {
      level: "warn",
      text: "⚠ 本回合达到输出上限（max_tokens）且未生成可见正文；可收窄任务或分步提问",
    };
  }
  if (classified.delivery === "empty") {
    return {
      level: "warn",
      text: `⚠ 模型正常停止（${classified.terminalStopReason ?? "end_turn"}）但未生成可见正文`,
    };
  }
  if (classified.terminalStopReason === "tool_use") {
    return {
      level: "warn",
      text: "⚠ 本回合异常结束（stop_reason=tool_use 但未包含工具调用块）",
    };
  }
  return null;
}
