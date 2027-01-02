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
  TuiAltScreen,
  type Component,
  type Focusable,
  type Terminal,
  type TUI,
} from "@earendil-works/pi-tui";
import type { AskFn } from "../permissions/gate.ts";
import type { ContentBlock } from "../core/types.ts";
import { describeSubagentDelivery } from "./delivery-format.ts";
import type { Renderer } from "./types.ts";
import type { CompactionView, TokenUsageView, ToolCallView, ViewModel, ViewModelDelta, ViewModelEntry } from "./view-model.ts";

export interface TuiStartupView {
  model: string;
  presetName: string;
  traceFile: string;
  resumeBanner?: string;
}

/**
 * 多个 TUI 共享同一个底层终端时，只允许底层终端启动 / 停止一次。
 * 主屏与临时备用屏切换时仅移交 input / resize 回调，避免重复键盘协议握手。
 */
export class SharedTerminal implements Terminal {
  private onInput?: ((data: string) => void) | undefined;
  private onResize?: (() => void) | undefined;
  private processStarted = false;
  private handoffCount = 0;

  constructor(private readonly terminal: Terminal) {}

  beginHandoff(): void {
    this.handoffCount += 1;
  }

  endHandoff(): void {
    this.handoffCount = Math.max(0, this.handoffCount - 1);
  }

  start(onInput: (data: string) => void, onResize: () => void): void {
    this.onInput = onInput;
    this.onResize = onResize;
    if (this.processStarted) return;
    this.terminal.start(
      (data) => this.onInput?.(data),
      () => this.onResize?.(),
    );
    this.processStarted = true;
  }

  stop(): void {
    this.onInput = undefined;
    this.onResize = undefined;
    if (this.handoffCount > 0) return;
    this.terminal.stop();
    this.processStarted = false;
  }

  async drainInput(maxMs?: number, idleMs?: number): Promise<void> {
    await this.terminal.drainInput(maxMs, idleMs);
  }

  write(data: string): void {
    this.terminal.write(data);
  }

  get columns(): number {
    return this.terminal.columns;
  }

  get rows(): number {
    return this.terminal.rows;
  }

  get kittyProtocolActive(): boolean {
    return this.terminal.kittyProtocolActive;
  }

  moveBy(lines: number): void {
    this.terminal.moveBy(lines);
  }

  hideCursor(): void {
    this.terminal.hideCursor();
  }

  showCursor(): void {
    this.terminal.showCursor();
  }

  clearLine(): void {
    this.terminal.clearLine();
  }

  clearFromCursor(): void {
    this.terminal.clearFromCursor();
  }

  clearScreen(): void {
    this.terminal.clearScreen();
  }

  setTitle(title: string): void {
    this.terminal.setTitle(title);
  }

  setProgress(active: boolean): void {
    this.terminal.setProgress(active);
  }
}

/** 历史流组件：只追加内容，避免修改已进入原生 scrollback 的旧行；按终端宽度增量缓存换行结果。 */
export class HistoryStreamComponent implements Component {
  private lines: string[] = [];
  private streamActive = false;
  private cachedWidth = 0;
  private wrappedLines: string[] = [];
  /** 每条逻辑行在 wrappedLines 中的起始偏移，供流式末行更新时 O(1) 截断重排 */
  private visualOffsetByLine: number[] = [];
  private dirtyFrom = 0;

  reset(): void {
    this.lines = [];
    this.streamActive = false;
    this.cachedWidth = 0;
    this.wrappedLines = [];
    this.visualOffsetByLine = [];
    this.dirtyFrom = 0;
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
        const mark = toolCallMark(entry.view);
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
      case "subagent-end": {
        const info = describeSubagentDelivery(entry.data);
        if (info !== null) {
          const tokens = entry.data.inputTokens + entry.data.outputTokens;
          this.appendLine(`↳ 子 agent 结束：${info.icon} ${info.label}（${entry.data.modelCalls} 次调用 · ${tokens} tokens）`);
          if (info.nextStep !== undefined) this.appendLine(`  下一步：${info.nextStep}`);
        } else {
          this.appendLine(`↳ 子 agent 结束：${entry.data.reason}`);
        }
        break;
      }
      case "turn-end":
        this.finishStream();
        this.appendLine(`— turn 结束：${entry.data.reason}`);
        if (entry.notice !== undefined) this.appendLine(entry.notice.text);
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
    this.cachedWidth = 0;
    this.wrappedLines = [];
    this.visualOffsetByLine = [];
    this.dirtyFrom = 0;
  }

  render(width: number): string[] {
    if (this.lines.length === 0) return [];
    const maxWidth = Math.max(1, width);
    if (this.cachedWidth !== maxWidth) {
      this.cachedWidth = maxWidth;
      this.wrappedLines = [];
      this.visualOffsetByLine = [];
      this.dirtyFrom = 0;
    }
    if (this.dirtyFrom < this.lines.length) {
      const startOffset = this.dirtyFrom < this.visualOffsetByLine.length
        ? this.visualOffsetByLine[this.dirtyFrom]!
        : this.wrappedLines.length;
      this.wrappedLines.length = startOffset;
      this.visualOffsetByLine.length = this.dirtyFrom;
      for (let i = this.dirtyFrom; i < this.lines.length; i += 1) {
        this.visualOffsetByLine.push(this.wrappedLines.length);
        const line = this.lines[i]!;
        if (line === "") {
          this.wrappedLines.push("");
        } else {
          this.wrappedLines.push(...wrapTextWithAnsi(line, maxWidth));
        }
      }
      this.dirtyFrom = this.lines.length;
    }
    return this.wrappedLines.slice();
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
      const lastIndex = this.lines.length - 1;
      this.lines[lastIndex] += parts[i]!;
      if (lastIndex < this.dirtyFrom) this.dirtyFrom = lastIndex;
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
    const index = this.lines.length;
    this.lines.push(line);
    if (index < this.dirtyFrom) this.dirtyFrom = index;
  }
}

/** 底部状态栏：模型 / token / 压缩水位 / trace 路径分两行，避免窄终端全部被截掉。 */
export class StatusBarComponent implements Component {
  private startup?: TuiStartupView;
  private tokenUsage: TokenUsageView | undefined;
  private compaction: CompactionView | undefined;

  setStartup(startup: TuiStartupView): void {
    this.startup = startup;
  }

  update(viewModel: ViewModel): void {
    this.tokenUsage = viewModel.tokenUsage;
    this.compaction = viewModel.compaction;
  }

  updateMetrics(tokenUsage?: TokenUsageView, compaction?: CompactionView): void {
    if (tokenUsage !== undefined) this.tokenUsage = tokenUsage;
    if (compaction !== undefined) this.compaction = compaction;
  }

  invalidate(): void {
    // 每次渲染均由快照重建文本，无需缓存失效。
  }

  render(width: number): string[] {
    if (this.startup === undefined) return [];
    const usage = this.tokenUsage?.total;
    const compaction = this.compaction;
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

/** 工具结果全文查看器：在临时 alternate screen 中渲染，退出后不进入主屏 scrollback。 */
export interface ToolResultOverlayOptions {
  onClose: () => void;
  /** 结果区固定可见行数。pi-tui overlay 只把 render(width) 的行叠到 viewport。 */
  visibleLines?: number;
}

export class ToolResultOverlayComponent implements Component, Focusable {
  focused = false;
  private calls: ToolCallView[] = [];
  private selectedIndex = 0;
  private firstLine = 0;
  private readonly visibleLineCount: number;
  private viewportHeight: number;
  private wrapCache: { callId: string; result: string | undefined; innerWidth: number; lines: string[] } | null = null;

  constructor(private readonly options: ToolResultOverlayOptions) {
    this.visibleLineCount = Math.max(1, options.visibleLines ?? 14);
    this.viewportHeight = this.visibleLineCount;
  }

  /** 临时备用屏打开时按终端高度收敛可见行数。 */
  setViewportHeight(height: number): void {
    this.viewportHeight = Math.max(1, height);
  }

  /** 只收集已有结果全文；running 的调用仍留在历史流中。 */
  update(toolCalls: readonly ToolCallView[]): void {
    const previousCallId = this.calls[this.selectedIndex]?.callId;
    this.calls = toolCalls.filter((call) => call.result !== undefined);
    const previousIndex = previousCallId === undefined ? -1 : this.calls.findIndex((call) => call.callId === previousCallId);
    this.selectedIndex =
      previousIndex >= 0 ? previousIndex
      : this.calls.length === 0 ? 0
      : this.calls.length - 1;
  }

  /** 增量更新单条已有结果的调用，避免在纯文本 chunk 热路径全量过滤工具列表。 */
  upsertCall(call: ToolCallView): void {
    if (call.result === undefined) return;
    const existingIndex = this.calls.findIndex((c) => c.callId === call.callId);
    if (existingIndex >= 0) {
      this.calls[existingIndex] = call;
    } else {
      const hadSelection = this.calls.length > 0;
      this.calls.push(call);
      if (!hadSelection) this.selectedIndex = 0;
    }
  }

  open(): boolean {
    if (this.calls.length === 0) return false;
    this.selectedIndex = this.calls.length - 1;
    this.firstLine = 0;
    return true;
  }

  invalidate(): void {
    this.wrapCache = null;
  }

  render(width: number): string[] {
    const call = this.calls[this.selectedIndex];
    if (call === undefined) return [];
    const maxWidth = Math.max(1, width);
    const innerWidth = Math.max(1, width - 2);
    let resultLines: string[];
    if (
      this.wrapCache !== null &&
      this.wrapCache.callId === call.callId &&
      this.wrapCache.result === call.result &&
      this.wrapCache.innerWidth === innerWidth
    ) {
      resultLines = this.wrapCache.lines;
    } else {
      resultLines =
        call.result === ""
          ? ["（空结果）"]
          : (call.result ?? "").split("\n").flatMap((line) => line === "" ? [""] : wrapTextWithAnsi(line, innerWidth));
      this.wrapCache = { callId: call.callId, result: call.result, innerWidth, lines: resultLines };
    }
    const visibleLineCount = this.viewportHeight;
    this.firstLine = Math.min(this.firstLine, Math.max(0, resultLines.length - visibleLineCount));
    const visible = resultLines.slice(this.firstLine, this.firstLine + visibleLineCount);
    const mark = toolCallMark(call);
    const title = `┌─ 工具结果 ${mark} ${call.toolName} · ${this.selectedIndex + 1}/${this.calls.length} · ${call.durationMs ?? 0}ms`;
    const position = `  行 ${this.firstLine + 1}-${this.firstLine + visible.length} / ${resultLines.length}`;
    const footer = "└─ ↑↓ 滚动 · PgUp/PgDn 翻页 · Home/End 首尾 · ←/→ 切换 · Esc 收起";
    return [
      truncateToWidth(title, maxWidth),
      ...visible.map((line) => truncateToWidth(`│ ${line}`, maxWidth)),
      truncateToWidth(footer, maxWidth),
      truncateToWidth(position, maxWidth),
    ];
  }

  handleInput(data: string): void {
    const callCount = this.calls.length;
    if (callCount === 0) return;
    if (matchesKey(data, "escape") || matchesKey(data, "ctrl+o")) {
      this.options.onClose();
      return;
    }
    if (matchesKey(data, "up")) {
      this.firstLine = Math.max(0, this.firstLine - 1);
    } else if (matchesKey(data, "down")) {
      this.firstLine += 1;
    } else if (matchesKey(data, "pageUp")) {
      this.firstLine = Math.max(0, this.firstLine - this.viewportHeight);
    } else if (matchesKey(data, "pageDown")) {
      this.firstLine += this.viewportHeight;
    } else if (matchesKey(data, "home")) {
      this.firstLine = 0;
    } else if (matchesKey(data, "end")) {
      this.firstLine = Number.MAX_SAFE_INTEGER;
    } else if (
      matchesKey(data, "left") ||
      matchesKey(data, "shift+tab")
    ) {
      this.select((this.selectedIndex - 1 + callCount) % callCount);
    } else if (
      matchesKey(data, "right") ||
      matchesKey(data, "tab")
    ) {
      this.select((this.selectedIndex + 1) % callCount);
    }
  }

  private select(index: number): void {
    this.selectedIndex = index;
    this.firstLine = 0;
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
  readonly toolResultOverlay = new ToolResultOverlayComponent({
    onClose: () => this.closeToolResult(),
  });
  private lastSeq = 0;
  private startup?: TuiStartupView;
  private initialViewModel?: ViewModel;
  private toolResultViewer: TuiAltScreen | null = null;

  constructor(private readonly options: TuiRendererOptions) {
    this.tui = options.tui;
    this.tui.addChild(this.history);
    this.tui.addChild(this.options.editor);
    this.tui.addChild(this.confirmation);
    this.tui.addChild(this.status);
  }

  configure(startup: TuiStartupView): void {
    this.startup = startup;
    this.status.setStartup(startup);
    this.rebuildInitialHistory();
  }

  start(): void {
    this.tui.start();
  }

  /**
   * 最终退出前吸收晚到的键盘协议响应。
   *
   * ProcessTerminal.stop() 是同步的；如果先恢复回显，iTerm2 等终端的晚到响应
   * 会被回显到旧输入区，甚至泄漏到父 shell。这里先禁用协议并等待输入空闲，
   * 再由 stop() 清理终端状态。
   */
  async drainInput(): Promise<void> {
    await this.tui.terminal.drainInput(150, 50);
  }

  stop(): void {
    this.closeToolResult();
    this.tui.stop();
  }

  prime(viewModel: ViewModel): void {
    this.initialViewModel = viewModel;
    this.rebuildInitialHistory();
    this.status.update(viewModel);
    this.toolResultOverlay.update(viewModel.toolCalls);
  }

  render(viewModel: ViewModel): void {
    const nextSeq = lastSeq(viewModel);
    for (const entry of viewModel.entries) {
      if (entry.seq > this.lastSeq) this.history.appendEntry(entry);
    }
    this.lastSeq = nextSeq;
    this.status.update(viewModel);
    this.toolResultOverlay.update(viewModel.toolCalls);
    // 查看器打开时主 TUI 已暂停；新事件仍要刷新当前查看器。
    if (this.toolResultViewer !== null) this.toolResultViewer.requestRender();
    else this.tui.requestRender();
  }

  renderDelta(delta: ViewModelDelta): void {
    let changed = false;
    for (const entry of delta.entries) {
      if (entry.seq > this.lastSeq) {
        this.history.appendEntry(entry);
        this.lastSeq = entry.seq;
        changed = true;
      }
    }
    if (delta.tokenUsage !== undefined || delta.compaction !== undefined) {
      this.status.updateMetrics(delta.tokenUsage, delta.compaction);
      changed = true;
    }
    if (delta.updatedToolCall !== undefined && delta.updatedToolCall.result !== undefined) {
      this.toolResultOverlay.upsertCall(delta.updatedToolCall);
      changed = true;
    }
    if (!changed) return;
    if (this.toolResultViewer !== null) this.toolResultViewer.requestRender();
    else this.tui.requestRender();
  }

  get toolResultActive(): boolean {
    return this.toolResultViewer !== null;
  }

  toggleToolResult(): void {
    if (this.confirmation.isActive) return;
    if (this.toolResultViewer !== null) {
      this.closeToolResult();
      return;
    }
    if (!this.toolResultOverlay.open()) return;
    this.toolResultOverlay.setViewportHeight(Math.max(1, this.tui.terminal.rows - 3));
    const viewer = new TuiAltScreen(this.tui.terminal, false, undefined, { mouse: false });
    viewer.addChild(this.toolResultOverlay);
    viewer.setFocus(this.toolResultOverlay);
    this.toolResultViewer = viewer;
    // 主屏只保留现场，alternate screen 负责瞬态全文；底层终端只做回调移交。
    const terminal = this.tui.terminal;
    if (terminal instanceof SharedTerminal) terminal.beginHandoff();
    try {
      this.tui.stop({ preserveScreen: true });
      viewer.start();
    } finally {
      if (terminal instanceof SharedTerminal) terminal.endHandoff();
    }
  }

  closeToolResult(): void {
    const viewer = this.toolResultViewer;
    if (viewer === null) return;
    this.toolResultViewer = null;
    const terminal = viewer.terminal;
    if (terminal instanceof SharedTerminal) terminal.beginHandoff();
    try {
      viewer.stop({ preserveScreen: true });
      viewer.clear();
      this.tui.start();
      this.tui.setFocus(this.options.editor);
    } finally {
      if (terminal instanceof SharedTerminal) terminal.endHandoff();
    }
  }

  private rebuildInitialHistory(): void {
    this.history.reset();
    if (this.startup !== undefined) {
      this.history.appendNotice(
        `mo 已启动 · ${this.startup.model} · preset: ${this.startup.presetName}\n` +
        "（/exit 或 Ctrl-D 退出 · Ctrl-C 中止当前回合 · Ctrl-O 展开工具结果）",
      );
      if (this.startup.resumeBanner !== undefined && this.startup.resumeBanner !== "") {
        this.history.appendNotice(this.startup.resumeBanner);
      }
    }
    if (this.initialViewModel !== undefined) {
      let sawChunk = false;
      for (const entry of this.initialViewModel.entries) {
        if (entry.kind === "assistant-chunk") {
          sawChunk = true;
          this.history.appendEntry(entry);
        } else if (entry.kind === "assistant-message") {
          // 若快照已折叠释放 chunk，则对新历史组件回退渲染最终正文，避免漏字
          this.history.appendEntry(
            entry.message.streamed && !sawChunk
              ? { ...entry, message: { ...entry.message, streamed: false } }
              : entry,
          );
          sawChunk = false;
        } else {
          this.history.appendEntry(entry);
        }
      }
    }
    this.lastSeq = this.initialViewModel === undefined ? 0 : lastSeq(this.initialViewModel);
  }

  endTurn(): void {
    this.history.appendSeparator();
    this.tui.requestRender();
  }

  /** 中断 / EOF 的收尾文案必须在 stop 前同步落进主屏输出。 */
  renderExit(): void {
    this.closeToolResult();
    this.history.appendNotice("再见");
    this.tui.renderNow();
  }

  interruptConfirmation(): boolean {
    return this.confirmation.interrupt();
  }

  readonly ask: AskFn = async (info, signal) => {
    if (signal?.aborted) return false;
    const editor = this.options.editor;
    this.closeToolResult();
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

function toolCallMark(call: Pick<ToolCallView, "status" | "isError">): "✓" | "⚠" | "?" | "✗" {
  if (call.status === "partial") return "⚠";
  if (call.status === "unknown") return "?";
  if (call.status === "failed" || call.status === "cancelled" || call.isError === true) return "✗";
  return "✓";
}

function toolResultLines(result: string, isError: boolean): string[] {
  if (result === "") return isError ? ["  ✗ 工具返回错误"] : [];
  const lines = result.split("\n").slice(0, 12).map((line) => `  ${line}`);
  const total = result.split("\n").length;
  if (total > 12) lines.push(`  …（共 ${total} 行，Ctrl+O 展开全文）`);
  return lines;
}
