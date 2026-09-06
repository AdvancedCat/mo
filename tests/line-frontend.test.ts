/** M7 P1：LineFrontend 拥有输入循环、生命周期与回合中断状态的回归测试。 */
import { describe, expect, it } from "vitest";
import { PassThrough } from "node:stream";
import { once } from "node:events";
import { EventLog } from "../src/core/event-log.ts";
import { LineFrontend, type TurnRunner } from "../src/frontend/line.ts";
import type { Renderer } from "../src/render/types.ts";
import type { ViewModel } from "../src/render/view-model.ts";

class TestRenderer implements Renderer {
  primed: ViewModel[] = [];
  rendered: ViewModel[] = [];
  started = 0;
  stopped = 0;

  prime(viewModel: ViewModel): void {
    this.primed.push(viewModel);
  }

  render(viewModel: ViewModel): void {
    this.rendered.push(viewModel);
  }

  start(): void {
    this.started += 1;
  }

  stop(): void {
    this.stopped += 1;
  }

  readonly ask = async (): Promise<boolean> => false;
}

function setup(runTurn: TurnRunner) {
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks: string[] = [];
  output.on("data", (chunk: Buffer) => chunks.push(chunk.toString()));
  const log = new EventLog(null);
  const renderer = new TestRenderer();
  const frontend = new LineFrontend({
    log,
    input,
    output,
    createRenderer: () => renderer,
    runTurn,
  });
  return { input, output, chunks, log, renderer, frontend };
}

const startup = {
  mode: "repl" as const,
  model: "test-model",
  presetName: "minimal",
  traceFile: "/tmp/mo/traces/test.jsonl",
};

describe("LineFrontend", () => {
  it("print 模式执行一次回调并保留 completed=0 / aborted=1 的退出语义", async () => {
    const seen: Array<{ text: string; aborted: boolean }> = [];
    const { frontend } = setup(async (text, signal) => {
      seen.push({ text, aborted: signal.aborted });
      return "completed";
    });
    await expect(frontend.run({ ...startup, mode: "print", prompt: "一次性任务" })).resolves.toBe(0);
    expect(seen).toEqual([{ text: "一次性任务", aborted: false }]);
  });

  it("print 模式 aborted 回合返回退出码 1", async () => {
    const { frontend } = setup(async () => "aborted");
    await expect(frontend.run({ ...startup, mode: "print", prompt: "被中断" })).resolves.toBe(1);
  });

  it("REPL 依次提交输入，/exit 返回 0 并走完渲染生命周期", async () => {
    const seen: string[] = [];
    let releaseFirstTurn: (() => void) | undefined;
    const firstTurnStarted = new Promise<void>((resolve) => (releaseFirstTurn = resolve));
    const { input, output, chunks, log, renderer, frontend } = setup(async (text) => {
      seen.push(text);
      releaseFirstTurn?.();
      return "completed";
    });

    const running = frontend.run(startup);
    await once(output, "data"); // 启动横幅
    input.write("你好\n");
    await firstTurnStarted;
    await new Promise((resolve) => setImmediate(resolve));
    input.write("/exit\n");
    await expect(running).resolves.toBe(0);

    expect(seen).toEqual(["你好"]);
    expect(chunks.join("").match(/❯ /g)).toHaveLength(2); // 两次提问；/exit 沿用旧行为，不额外打印再见
    expect(renderer.started).toBe(1);
    expect(renderer.stopped).toBe(1);
    const renderedBeforeClose = renderer.rendered.length;
    log.append("user/message", { message: { role: "user", content: "after close" } });
    expect(renderer.rendered).toHaveLength(renderedBeforeClose); // unsubscribe 生效
  });

  it("EOF（Ctrl-D）优雅返回 0，挂起提问不悬挂", async () => {
    const { input, output, frontend } = setup(async () => "completed");
    const running = frontend.run(startup);
    await once(output, "data");
    input.end();
    await expect(running).resolves.toBe(0);
  });
});
