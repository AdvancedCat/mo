/**
 * pi-tui 行内式渲染器（M7 P2）。
 *
 * 布局采用 Pi 验证过的 main-screen 模式：历史持续追加到终端原生 scrollback，
 * 输入框 / 权限确认区 / 状态栏作为后续组件钉在输出末尾。这里只消费 ViewModel，
 * 不监听事件流；事件到界面的投影仍由 ViewModelStore 统一驱动。
 */
import {
  CURSOR_MARKER,
  matchesKey,
  truncateToWidth,
  wrapTextWithAnsi,
  type Component,
  type Focusable,
  type TUI,
} from "@earendil-works/pi-tui";
import type { AskFn } from "../permissions/gate.ts";
import type { ContentBlock } from "../core/types.ts";
import type { Renderer } from "./types.ts";
import type { ViewModel, ViewModelEntry } from "./view-model.ts";

export interface TuiStartupView {
  model: string;
  presetName: string;
  traceFile: string;
  resumeBanner?: string;
}

/** 历史流组件：只追加内容，避免修改已进入原生 scrollback 的旧行。 */
export class HistoryStreamComponent implements Component {
  private lines: string[] = [];
  private streamActive = false;

  reset(): void {
    this.lines = [];
    this.streamActive = false;
  }

  appendEntry(entry: ViewModelEntry): void {
    switch (entry.kind) {
      case "user-message":
        this.finishStream();
        this.appendPrefixed("你 › ", contentText(entry.message.content));
        break;
      case "assistant-chunk":
        if (entry.chunk.type === "text-delta") {
          this.appendStreamText(entry.chunk.text);
        } else if (entry.chunk.type === "block-start" && entry.chunk.blockType === "tool_use") {
          this.finishStream();
          this.appendLine(`⚡ ${entry.chunk.name ?? "tool"}`);
        }
        break;
      case "assistant-message":
        if (entry.message.streamed) {
          // 文本已在 assistant/chunk 中流式输出；这里只负责收束流式行。
          this.finishStream();
        } else {
          this.appendPrefixed("mo › ", contentText(entry.message.content));
        }
        break;
      case "permission-request":
        this.finishStream();
        this.appendLine(`⟐ 权限请求 ${entry.view.toolName} ${entry.view.inputPreview}`);
        break;
      case "permission-decision":
        this.appendLine(`⟐ 权限决策 ${entry.view.decision ?? "deny"}${entry.view.auto ? " · auto" : ""}`);
        break;
      case "tool-started":
        this.finishStream();
        this.appendLine(`⚡ ${entry.view.toolName} 运行中…`);
        break;
      case "tool-result": {
        this.finishStream();
        const mark = entry.view.isError === true ? "✗" : "✓";
        this.appendLine(`${mark} ${entry.view.toolName} (${entry.view.durationMs ?? 0}ms)`);
        for (const line of toolResultLines(entry.view.result ?? "", entry.view.isError === true)) this.appendLine(line);
        break;
      }
      case "compaction-start":
        this.appendLine(`⇩ 上下文压缩开始：水位 ${(entry.view.waterline * 100).toFixed(0)}%`);
        break;
      case "compaction-end":
        this.appendLine(`⇩ 上下文压缩完成：丢弃 ${entry.view.droppedMessages ?? 0} 条 / 保留 ${entry.view.keptMessages ?? 0} 条`);
        break;
      case "subagent-started":
        this.appendLine(`↳ 子 agent 启动：${entry.data.model}`);
        break;
      case "subagent-end":
        this.appendLine(`↳ 子 agent 结束：${entry.data.reason}`);
        break;
      case "turn-end":
        this.finishStream();
        this.appendLine(`— turn 结束：${entry.data.reason}`);
        break;
      case "agent-error":
        this.finishStream();
        this.appendLine(`[error·${entry.data.stage}] ${entry.data.message}`);
        break;
    }
  }

  appendNotice(text: string): void {
    this.finishStream();
    for (const line of text.split("\n")) this.appendLine(line);
  }

  appendSeparator(): void {
    this.finishStream();
    this.appendLine("");
  }

  invalidate(): void {
    // 行数据按当前宽度重新 wrap，无需额外缓存失效。
  }

  render(width: number): string[] {
    if (this.lines.length === 0) return [];
    const result: string[] = [];
    const maxWidth = Math.max(1, width);
    for (const line of this.lines) {
      if (line === "") {
        result.push("");
        continue;
      }
      result.push(...wrapTextWithAnsi(line, maxWidth));
    }
    return result;
  }

  private appendStreamText(text: string): void {
    if (!this.streamActive) {
      this.appendLine("mo › ");
      this.streamActive = true;
    }
    const parts = text.split("\n");
    for (let i = 0; i < parts.length; i += 1) {
      if (i > 0) {
        this.appendLine("");
        this.streamActive = true;
      }
      this.lines[this.lines.length - 1] += parts[i]!;
    }
  }

  private finishStream(): void {
    this.streamActive = false;
  }

  private appendPrefixed(prefix: string, text: string): void {
    const lines = text.split("\n");
    this.appendLine(prefix + lines[0]!);
    for (const line of lines.slice(1)) this.appendLine(`  ${line}`);
  }

  private appendLine(line: string): void {
    this.lines.push(line);
  }
}

/** 底部状态栏：模型 / token / 压缩水位 / trace 路径分两行，避免窄终端全部被截掉。 */
export class StatusBarComponent implements Component {
  private startup?: TuiStartupView;
  private viewModel?: ViewModel;

  setStartup(startup: TuiStartupView): void {
    this.startup = startup;
  }

  update(viewModel: ViewModel): void {
    this.viewModel = viewModel;
  }

  invalidate(): void {
    // 每次渲染均由快照重建文本，无需缓存失效。
  }

  render(width: number): string[] {
    if (this.startup === undefined) return [];
    const usage = this.viewModel?.tokenUsage.total;
    const compaction = this.viewModel?.compaction;
    const first =
      `${this.startup.model} · token ${usage?.inputTokens ?? 0}/${usage?.outputTokens ?? 0}` +
      (compaction === undefined ? "" : ` · 压缩 ${Math.round(compaction.waterline * 100)}%`);
    return [
      truncateToWidth(first, Math.max(1, width)),
      truncateToWidth(`trace ${this.startup.traceFile}`, Math.max(1, width)),
    ];
  }
}

/** 权限确认区：y 允许，n/N/Enter/Esc/Ctrl-C 拒绝（fail-closed）。 */
export class PermissionConfirmationComponent implements Component, Focusable {
  focused = false;
  private active = false;
  private question = "";
  private resolve: ((value: boolean) => void) | null = null;

  ask(question: string): Promise<boolean> {
    if (this.active) throw new Error("已有权限确认未完成");
    return new Promise((resolve) => {
      this.active = true;
      this.question = question;
      this.resolve = resolve;
    });
  }

  get isActive(): boolean {
    return this.active;
  }

  interrupt(): boolean {
    if (!this.active) return false;
    this.finish(false);
    return true;
  }

  invalidate(): void {
    // 文本即时渲染，没有缓存。
  }

  render(width: number): string[] {
    if (!this.active) return [];
    const maxWidth = Math.max(1, width);
    const questionLines = wrapTextWithAnsi(`允许 ${this.question} ?`, Math.max(1, width - 2))
      .map((line) => truncateToWidth(`│ ${line}`, maxWidth));
    const yes = this.focused ? `${CURSOR_MARKER}y` : "y";
    return [
      truncateToWidth("┌─ 权限确认", maxWidth),
      ...questionLines,
      truncateToWidth(`└─ ${yes} 允许 · n/Enter/Esc/Ctrl-C 拒绝`, maxWidth),
    ];
  }

  handleInput(data: string): void {
    if (!this.active) return;
    const key = data.toLowerCase();
    if (key === "y" || matchesKey(data, "y")) {
      this.finish(true);
    } else if (key === "n" || matchesKey(data, "n") || matchesKey(data, "enter") || matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
      this.finish(false);
    }
  }

  private finish(value: boolean): void {
    this.active = false;
    this.question = "";
    const resolve = this.resolve;
    this.resolve = null;
    resolve?.(value);
  }
}

export interface TuiRendererOptions {
  tui: TUI;
  /** 输入框由前端拥有，渲染器只负责把它插在历史流与确认区之间。 */
  editor: Component & { disableSubmit: boolean };
}

export class TuiRenderer implements Renderer {
  readonly tui: TUI;
  readonly history = new HistoryStreamComponent();
  readonly status = new StatusBarComponent();
  readonly confirmation = new PermissionConfirmationComponent();
  private lastSeq = 0;

  constructor(private readonly options: TuiRendererOptions) {
    this.tui = options.tui;
    this.tui.addChild(this.history);
    this.tui.addChild(this.options.editor);
    this.tui.addChild(this.confirmation);
    this.tui.addChild(this.status);
  }

  configure(startup: TuiStartupView): void {
    this.status.setStartup(startup);
    this.history.appendNotice(
      `mo 已启动 · ${startup.model} · preset: ${startup.presetName}\n` +
      "（/exit 或 Ctrl-D 退出 · Ctrl-C 中止当前回合）",
    );
    if (startup.resumeBanner !== undefined && startup.resumeBanner !== "") {
      this.history.appendNotice(startup.resumeBanner);
    }
  }

  start(): void {
    this.tui.start();
  }

  stop(): void {
    this.tui.stop();
  }

  prime(viewModel: ViewModel): void {
    this.history.reset();
    for (const entry of viewModel.entries) this.history.appendEntry(entry);
    this.lastSeq = lastSeq(viewModel);
    this.status.update(viewModel);
  }

  render(viewModel: ViewModel): void {
    const nextSeq = lastSeq(viewModel);
    for (const entry of viewModel.entries) {
      if (entry.seq > this.lastSeq) this.history.appendEntry(entry);
    }
    this.lastSeq = nextSeq;
    this.status.update(viewModel);
    this.tui.requestRender();
  }

  endTurn(): void {
    this.history.appendSeparator();
    this.tui.requestRender();
  }

  /** 中断 / EOF 的收尾文案必须在 stop 前同步落进主屏输出。 */
  renderExit(): void {
    this.history.appendNotice("再见");
    this.tui.renderNow();
  }

  interruptConfirmation(): boolean {
    return this.confirmation.interrupt();
  }

  readonly ask: AskFn = async (info, signal) => {
    if (signal?.aborted) return false;
    const editor = this.options.editor;
    editor.disableSubmit = true;
    this.tui.setFocus(this.confirmation);
    const abort = (): void => {
      void this.confirmation.interrupt();
    };
    signal?.addEventListener("abort", abort, { once: true });
    try {
      return await this.confirmation.ask(`执行 ${info.toolName} ${info.inputPreview}`);
    } finally {
      signal?.removeEventListener("abort", abort);
      editor.disableSubmit = false;
      this.tui.setFocus(this.options.editor);
      this.tui.requestRender();
    }
  };
}

function lastSeq(viewModel: ViewModel): number {
  return viewModel.entries.reduce((max, entry) => Math.max(max, entry.seq), 0);
}

function contentText(content: string | ContentBlock[]): string {
  if (typeof content === "string") return content;
  return content
    .map((block) => {
      if (block.type === "text") return block.text;
      if (block.type === "tool_use") return `⚡ ${block.name}`;
      return "";
    })
    .filter((text) => text !== "")
    .join("\n");
}

function toolResultLines(result: string, isError: boolean): string[] {
  if (result === "") return isError ? ["  ✗ 工具返回错误"] : [];
  const lines = result.split("\n").slice(0, 12).map((line) => `  ${line}`);
  const total = result.split("\n").length;
  if (total > 12) lines.push(`  …（共 ${total} 行，P3 支持展开）`);
  return lines;
}
