/**
 * pi-tui 前端驱动器（M7 P2）。
 *
 * 与 LineFrontend 对称：这里拥有 raw-mode 输入、Editor 输入循环、Ctrl-C/Ctrl-D
 * 与回合 AbortController。Renderer 只负责 ViewModel 展示；print 模式在装配层
 * 永远不会进入这里，保证 eval 路径不变。
 */
import {
  Editor,
  ProcessTerminal,
  TuiMainScreen,
  matchesKey,
  type EditorTheme,
  type Terminal,
  type TUI,
} from "@earendil-works/pi-tui";
import type { EventLog } from "../core/event-log.ts";
import type { TurnEndReason } from "../core/types.ts";
import { SharedTerminal, TuiRenderer, type TuiStartupView } from "../render/tui.ts";
import { ViewModelStore } from "../render/view-model-store.ts";
import type { Frontend } from "./types.ts";
import type { TurnRunner } from "./line.ts";

export type { TuiStartupView };

export interface TuiFrontendOptions {
  log: EventLog;
  runTurn: TurnRunner;
  createTerminal?: () => Terminal;
  createRenderer?: (tui: TUI, editor: Editor) => TuiRenderer;
  /** 仅做 TTY 防线；ProcessTerminal 仍拥有真实 stdin/stdout */
  stdin?: { isTTY?: boolean };
  stdout?: { isTTY?: boolean };
  /** 可选脱敏函数（ADR-0010）：用户输入存入 Editor 历史前脱敏 */
  redactText?: (text: string) => string;
}

const plainEditorTheme: EditorTheme = {
  borderColor: (text) => text,
  selectList: {
    selectedPrefix: (text) => `> ${text}`,
    selectedText: (text) => text,
    description: (text) => text,
    scrollInfo: (text) => text,
    noMatch: (text) => text,
  },
};

export class TuiFrontend implements Frontend<TuiStartupView> {
  readonly renderer: TuiRenderer;
  private readonly editor: Editor;
  private readonly viewModelStore: ViewModelStore;
  private readonly unsubscribe: () => void;
  private turnController: AbortController | null = null;
  private running = false;
  private exitRequested = false;
  private pendingPrompt: ((value: string | null) => void) | null = null;
  private readonly stdin: { isTTY?: boolean };
  private readonly stdout: { isTTY?: boolean };

  constructor(private readonly options: TuiFrontendOptions) {
    this.stdin = options.stdin ?? process.stdin;
    this.stdout = options.stdout ?? process.stdout;
    const terminal = options.createTerminal?.() ?? new ProcessTerminal();
    const sharedTerminal = new SharedTerminal(terminal);
    const tui = new TuiMainScreen(sharedTerminal);
    this.editor = new Editor(tui, plainEditorTheme);
    this.renderer =
      options.createRenderer?.(tui, this.editor) ??
      new TuiRenderer({ tui, editor: this.editor });
    this.editor.onSubmit = (text) => {
      if (this.turnController === null) this.pendingPrompt?.(text);
    };
    // 构造时先建立恢复历史基线；随后订阅的事件（含瞬态 chunk）驱动增量展示。
    this.viewModelStore = new ViewModelStore(this.renderer, options.log.persisted());
    this.unsubscribe = options.log.subscribe((event) => this.viewModelStore.append(event));
  }

  async run(startup: TuiStartupView): Promise<number | undefined> {
    // 装配层已回退非 TTY；这里是第二道防线，防止绕过 cli.ts 直接启动后挂死。
    if (this.stdin.isTTY !== true || this.stdout.isTTY !== true) {
      this.unsubscribe();
      throw new Error("TUI 需要交互终端（stdin/stdout 均为 TTY）；非交互环境请使用 --ui line 或 -p");
    }
    if (this.running) throw new Error("TuiFrontend 不能重复启动");
    this.running = true;
    this.exitRequested = false;
    this.renderer.configure(startup);
    this.editor.disableSubmit = false;

    const onInput = (data: string): { consume: true } | undefined => {
      if (matchesKey(data, "ctrl+c")) {
        if (this.renderer.interruptConfirmation()) return { consume: true };
        if (this.turnController !== null) {
          this.turnController.abort();
          return { consume: true };
        }
        this.requestExit();
        return { consume: true };
      }
      if (matchesKey(data, "ctrl+o")) {
        this.renderer.toggleToolResult();
        return { consume: true };
      }
      if (matchesKey(data, "ctrl+d")) {
        if (this.renderer.interruptConfirmation()) return { consume: true };
        // readline 语义：输入框非空时 Ctrl-D 不触发 EOF，只由 Editor 处理光标/编辑。
        if (this.turnController === null && this.editor.getText() === "") this.requestExit();
        return { consume: true };
      }
      return undefined;
    };
    const removeInputListener = this.renderer.tui.addInputListener(onInput);
    const onSignal = () => {
      if (this.renderer.interruptConfirmation()) return;
      if (this.turnController !== null) {
        this.turnController.abort();
      } else {
        this.requestExit();
      }
    };
    process.on("SIGINT", onSignal);

    try {
      this.renderer.tui.setFocus(this.editor);
      this.renderer.start();
      for (;;) {
        const rawText = await this.askPrompt();
        if (rawText === null || this.exitRequested) {
          this.renderer.renderExit();
          return 0;
        }
        const text = rawText.trim();
        if (text === "/exit") return 0;
        if (text.length === 0) continue;
        this.editor.addToHistory(this.options.redactText ? this.options.redactText(text) : text);
        await this.invokeTurn(text);
      }
    } finally {
      process.off("SIGINT", onSignal);
      removeInputListener();
      this.pendingPrompt?.(null);
      this.pendingPrompt = null;
      this.editor.disableSubmit = true;
      await this.renderer.drainInput();
      this.renderer.stop();
      this.unsubscribe();
      this.running = false;
    }
  }

  private async invokeTurn(text: string): Promise<TurnEndReason> {
    const controller = new AbortController();
    this.turnController = controller;
    this.editor.disableSubmit = true;
    try {
      return await this.options.runTurn(text, controller.signal);
    } finally {
      this.turnController = null;
      this.renderer.endTurn();
      this.editor.disableSubmit = false;
    }
  }

  private askPrompt(): Promise<string | null> {
    return new Promise((resolve) => {
      this.pendingPrompt = resolve;
    });
  }

  private requestExit(): void {
    this.exitRequested = true;
    this.pendingPrompt?.(null);
  }

}
