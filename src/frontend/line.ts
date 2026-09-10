/**
 * 行式前端驱动器（M7 P1）。
 *
 * 从 cli.ts 原样迁入 readline REPL：这里拥有全局唯一 readline、SIGINT 处理、
 * 回合 AbortController 与终端生命周期；装配层只负责把 runTurn 回调注入进来。
 * print 模式同样经此入口，保证 -p 不进入未来 TUI 的终端接管路径。
 */
import readline from "node:readline/promises";
import type { Interface } from "node:readline/promises";
import type { EventLog } from "../core/event-log.ts";
import type { TurnEndReason } from "../core/types.ts";
import type { Renderer } from "../render/types.ts";
import { ViewModelStore } from "../render/view-model-store.ts";
import type { Frontend } from "./types.ts";

export type TurnRunner = (text: string, signal: AbortSignal) => Promise<TurnEndReason>;

export interface LineStartupInfo {
  mode: "print" | "repl";
  model: string;
  presetName: string;
  traceFile: string;
  resumeBanner?: string;
  prompt?: string;
}

interface LineFrontendOptions {
  log: EventLog;
  createRenderer: (rl: Interface) => Renderer;
  runTurn: TurnRunner;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
}

export class LineFrontend implements Frontend<LineStartupInfo> {
  readonly renderer: Renderer;
  private readonly rl: Interface;
  private readonly viewModelStore: ViewModelStore;
  private readonly unsubscribe: () => void;
  private turnController: AbortController | null = null;
  private running = false;
  private interruptExit = false;
  /** 挂起中的 REPL 提问；readline close 时立即兑现 null，避免 EOF 路径挂死 */
  private pendingPrompt: ((value: string | null) => void) | null = null;

  constructor(private readonly options: LineFrontendOptions) {
    this.rl = readline.createInterface({
      input: options.input ?? process.stdin,
      output: options.output ?? process.stdout,
    });
    this.renderer = options.createRenderer(this.rl);
    // PassThrough、管道与真实 stdin 的 close/reject 细节不完全一致；统一在 close 兑现挂起提问
    this.rl.on("close", () => this.pendingPrompt?.(null));
    // 构造时先把恢复历史建成基线，再订阅后续事件；行式渲染器 prime() 只推进游标不输出
    this.viewModelStore = new ViewModelStore(this.renderer, options.log.persisted());
    this.unsubscribe = options.log.subscribe((event) => this.viewModelStore.append(event));
  }

  async run(startup: LineStartupInfo): Promise<number | undefined> {
    if (this.running) throw new Error("LineFrontend 不能重复启动");
    this.running = true;
    this.interruptExit = false;
    await this.renderer.start?.();
    const onInterrupt = () => {
      if (this.turnController) {
        this.turnController.abort();
      } else {
        this.interruptExit = true;
        this.write("\n再见\n");
        this.rl.close();
      }
    };
    process.on("SIGINT", onInterrupt);
    this.rl.on("SIGINT", onInterrupt);

    try {
      if (startup.mode === "print") {
        const reason = await this.invokeTurn(startup.prompt!);
        this.write(`\n[trace: ${startup.traceFile} · turn: ${reason}]\n`);
        return reason === "completed" ? 0 : 1;
      }

      this.write(
        `mo 已启动 · ${startup.model} · preset: ${startup.presetName} · trace: ${startup.traceFile}\n` +
        "（/exit 或 Ctrl-D 退出 · Ctrl-C 中止当前回合）\n",
      );
      if (startup.resumeBanner !== undefined && startup.resumeBanner !== "") {
        this.write(`${startup.resumeBanner}\n`);
      }

      for (;;) {
        let rawText: string | null;
        try {
          rawText = await this.askPrompt();
        } catch {
          rawText = null;
        }
        if (rawText === null) {
          // stdin 关闭（Ctrl-D / EOF）：挂起提问由 askPrompt 统一兑现 null
          // SIGINT 的再见由 onInterrupt 打印，这里不能重复
          if (!this.interruptExit) this.write("\n再见\n");
          return 0;
        }
        const text = rawText.trim();
        if (text === "/exit") return 0;
        if (text.length === 0) continue;
        await this.invokeTurn(text);
        this.write("\n"); // 回合输出与下一个提示符之间保底换行（模型回答常无尾换行）
      }
    } finally {
      process.off("SIGINT", onInterrupt);
      this.rl.off("SIGINT", onInterrupt);
      await this.renderer.stop?.();
      this.rl.close();
      this.unsubscribe();
      this.running = false;
    }
  }


  /** 输出统一走注入流，测试与非默认 stdout 场景不偷用全局状态 */
  private write(text: string): void {
    (this.options.output ?? process.stdout).write(text);
  }

  /** 挂起提问必须可被 close 收场；正常 line 由 readline promise 兑现 */
  private askPrompt(): Promise<string | null> {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value: string | null): void => {
        if (settled) return;
        settled = true;
        this.pendingPrompt = null;
        resolve(value);
      };
      this.pendingPrompt = finish;
      void this.rl.question("❯ ").then(
        (text) => finish(text),
        () => finish(null),
      );
    });
  }

  private async invokeTurn(text: string): Promise<TurnEndReason> {
    this.turnController = new AbortController();
    try {
      return await this.options.runTurn(text, this.turnController.signal);
    } finally {
      this.turnController = null;
    }
  }
}
