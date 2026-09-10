/** M7 P2：TUI 只在交互 REPL 生效，print 与非 TTY 强制回退 line。 */
import { describe, expect, it } from "vitest";
import { selectUi } from "../src/cli.ts";

describe("selectUi", () => {
  it("默认与显式 line 均为 line", () => {
    expect(selectUi({}, { isTTY: true }, { isTTY: true })).toEqual({ ui: "line", reason: "default" });
    expect(selectUi({ ui: "line" }, {}, {})).toEqual({ ui: "line", reason: "explicit" });
  });

  it("交互 REPL 可以显式选择 TUI", () => {
    expect(selectUi({ ui: "tui" }, { isTTY: true }, { isTTY: true })).toEqual({ ui: "tui", reason: "explicit" });
  });

  it("-p 永远使用 line", () => {
    expect(selectUi({ ui: "tui", prompt: "任务" }, { isTTY: true }, { isTTY: true })).toEqual({
      ui: "line",
      reason: "print",
    });
  });

  it("stdin 或 stdout 非 TTY 时回退 line", () => {
    expect(selectUi({ ui: "tui" }, { isTTY: false }, { isTTY: true })).toEqual({ ui: "line", reason: "non-tty" });
    expect(selectUi({ ui: "tui" }, { isTTY: true }, { isTTY: false })).toEqual({ ui: "line", reason: "non-tty" });
  });
});
