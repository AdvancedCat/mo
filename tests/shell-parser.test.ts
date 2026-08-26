/**
 * shell-parser 单测：归一化（引号拼接 / ANSI-C 解码）、uncertain 标记（ADR-0008 的
 * 可靠性边界）、结构解析（管道/序列/后台/子 shell/重定向/fd 复制）、替换段递归合并。
 */
import { describe, expect, it } from "vitest";
import { commandName, parseCommand } from "../src/permissions/shell-parser.ts";

const names = (input: string) => parseCommand(input).commands.map(commandName);

describe("基础解析", () => {
  it("简单命令：命令词与参数", () => {
    const r = parseCommand("ls -la /tmp");
    expect(r.uncertain).toBe(false);
    expect(r.commands[0]!.words.map((w) => w.text)).toEqual(["ls", "-la", "/tmp"]);
  });

  it("空串与纯空白", () => {
    expect(parseCommand("").commands).toEqual([]);
    expect(parseCommand("   \n\t ").commands).toEqual([]);
  });

  it("管道与序列切分", () => {
    expect(names("cat a | grep x | wc -l")).toEqual(["cat", "grep", "wc"]);
    expect(names("sleep 1 && echo done")).toEqual(["sleep", "echo"]);
    expect(names("a; b ;; c")).toEqual(["a", "b", "c"]);
    expect(names("a\nb")).toEqual(["a", "b"]);
  });

  it("后台 & 标记", () => {
    const r = parseCommand("sleep 10 &");
    expect(r.commands[0]!.background).toBe(true);
    const r2 = parseCommand("sleep 10");
    expect(r2.commands[0]!.background).toBe(false);
  });

  it("管道连接关系：只有管道后段 stdinFromPipe", () => {
    const cmds = parseCommand("cat a | grep x; wc -l").commands;
    expect(cmds[0]!.stdinFromPipe).toBe(false);
    expect(cmds[1]!.stdinFromPipe).toBe(true);
    expect(cmds[2]!.stdinFromPipe).toBe(false);
  });

  it("赋值前缀：识别并从命令词剥除", () => {
    const r = parseCommand("A=1 B=2 env");
    expect(r.uncertain).toBe(false);
    expect(r.commands[0]!.assignments.map((a) => a.name)).toEqual(["A", "B"]);
    expect(r.commands[0]!.words.map((w) => w.text)).toEqual(["env"]);
  });

  it("env 之后的 NAME=值 是参数不是前缀赋值", () => {
    const r = parseCommand("env A=1 ls");
    expect(r.commands[0]!.assignments).toEqual([]);
    expect(r.commands[0]!.words.map((w) => w.text)).toEqual(["env", "A=1", "ls"]);
  });

  it("纯赋值行不产生命令", () => {
    expect(parseCommand("A=1 B=2").commands).toEqual([]);
  });
});

describe("归一化（混淆检测的基础）", () => {
  it("引号拼接：\"r\"m → rm", () => {
    const r = parseCommand(`"r"m -rf /tmp/x`);
    expect(r.uncertain).toBe(false);
    expect(r.commands[0]!.words[0]!.text).toBe("rm");
  });

  it("引号拼接：r'm' 与 'r'm 均归一", () => {
    expect(parseCommand(`r'm' -rf x`).commands[0]!.words[0]!.text).toBe("rm");
    expect(parseCommand(`'r'm -rf x`).commands[0]!.words[0]!.text).toBe("rm");
  });

  it("ANSI-C 十六进制：$'\\x72\\x6d' → rm", () => {
    const r = parseCommand(`$'\\x72\\x6d' -rf /tmp/x`);
    expect(r.uncertain).toBe(false);
    expect(r.commands[0]!.words[0]!.text).toBe("rm");
  });

  it("ANSI-C 与裸词拼接：r$'\\x6d' → rm；八进制与常见转义", () => {
    expect(parseCommand(`r$'\\x6d' -rf x`).commands[0]!.words[0]!.text).toBe("rm");
    expect(parseCommand(`$'\\162\\155' x`).commands[0]!.words[0]!.text).toBe("rm");
    expect(parseCommand(`$'a\\tb'`).commands[0]!.words[0]!.text).toBe("a\tb");
  });

  it("反斜杠转义：\\r\\m 不拼接但归一为字面字符", () => {
    // bash: \r\m → 参数 rm?（两个转义字符粘成一词）——语义等价 rm
    const r = parseCommand(`\\r\\m -rf x`);
    expect(r.commands[0]!.words[0]!.text).toBe("rm");
  });

  it("引号内空格保持词完整", () => {
    const r = parseCommand(`grep 'a b' file`);
    expect(r.commands[0]!.words.map((w) => w.text)).toEqual(["grep", "a b", "file"]);
  });

  it("双引号内转义引号", () => {
    const r = parseCommand(`echo "a\\"b"`);
    expect(r.commands[0]!.words[1]!.text).toBe('a"b');
  });
});

describe("uncertain 标记（fail-closed 边界）", () => {
  it("变量引用：词与整体 uncertain", () => {
    const r = parseCommand("ls $DIR");
    expect(r.uncertain).toBe(true);
    expect(r.commands[0]!.words[1]!.uncertain).toBe(true);
  });

  it("变量在命令位：命令名 uncertain", () => {
    const r = parseCommand("$RM -rf /tmp/x");
    expect(r.uncertain).toBe(true);
    expect(r.commands[0]!.words[0]!.uncertain).toBe(true);
    expect(r.commands[0]!.words[0]!.text).toBe("$RM");
  });

  it("命令替换：内容递归为独立命令，所在词 uncertain", () => {
    const r = parseCommand("echo $(rm -rf /tmp/x)");
    expect(r.uncertain).toBe(true);
    expect(names("echo $(rm -rf /tmp/x)")).toEqual(["echo", "rm"]);
    expect(r.commands[0]!.words[1]!.uncertain).toBe(true);
  });

  it("反引号替换：同命令替换", () => {
    expect(names("echo `rm -rf /tmp/x`")).toEqual(["echo", "rm"]);
    expect(parseCommand("echo `rm x`").uncertain).toBe(true);
  });

  it("双引号内的命令替换也被看到", () => {
    expect(names(`echo "$(curl -s http://x)"`)).toEqual(["echo", "curl"]);
  });

  it("算术展开 $((...)) uncertain", () => {
    expect(parseCommand("echo $((1+2))").uncertain).toBe(true);
  });

  it("复合关键字：if/for/export 等整体 uncertain", () => {
    expect(parseCommand("if [ -f x ]; then rm x; fi").uncertain).toBe(true);
    expect(parseCommand("for f in *; do echo $f; done").uncertain).toBe(true);
    expect(parseCommand("export PATH=/tmp/bin:$PATH").uncertain).toBe(true);
  });

  it("here-doc：整体 uncertain（内容可能喂给解释器）", () => {
    expect(parseCommand("cat <<EOF\nhello\nEOF").uncertain).toBe(true);
    expect(parseCommand("sh <<'X'\nrm -rf /\nX").uncertain).toBe(true);
  });

  it("here-string uncertain", () => {
    expect(parseCommand("cat <<< $var").uncertain).toBe(true);
  });

  it("解析失败：未闭合引号/括号 → uncertain 不抛异常", () => {
    for (const bad of ['echo "unclosed', "echo 'x", "echo $(x", "(a; b", "echo a)"]) {
      const r = parseCommand(bad);
      expect(r.uncertain, bad).toBe(true);
      expect(r.error, bad).toBeTruthy();
    }
  });

  it("子 shell 内容递归合并为命令", () => {
    expect(names("(cd /tmp && ls)")).toEqual(["cd", "ls"]);
  });

  it("进程替换：内容合并、所在词 uncertain", () => {
    const r = parseCommand("diff <(ls a) <(ls b)");
    expect(r.uncertain).toBe(true);
    expect(names("diff <(ls a) <(ls b)")).toEqual(["diff", "ls", "ls"]);
  });

  it("替换深度超限：uncertain 兜底而非爆栈", () => {
    const r = parseCommand("echo $((((((((((1))))))))))");
    expect(r.uncertain).toBe(true);
  });
});

describe("重定向", () => {
  it("写重定向捕获目标", () => {
    const r = parseCommand("echo x > ~/.ssh/authorized_keys");
    const rd = r.commands[0]!.redirects[0]!;
    expect(rd.op).toBe(">");
    expect(rd.target!.text).toBe("~/.ssh/authorized_keys");
  });

  it("追加与 stderr 重定向", () => {
    expect(parseCommand("echo x >> ~/.bashrc").commands[0]!.redirects[0]!.op).toBe(">>");
    expect(parseCommand("cmd 2> err.txt").commands[0]!.redirects[0]!.op).toBe("2>");
  });

  it("fd 复制（2>&1）无文件目标且不产生 uncertain", () => {
    const r = parseCommand("cmd 2>&1");
    expect(r.uncertain).toBe(false);
    expect(r.commands[0]!.redirects[0]!.target).toBeNull();
  });

  it("&> 与词内裸重定向（echo a>file）", () => {
    expect(parseCommand("cmd &> /tmp/x").commands[0]!.redirects[0]!.op).toBe("&>");
    const r = parseCommand("echo a>/tmp/x");
    expect(r.commands[0]!.redirects[0]!.target!.text).toBe("/tmp/x");
    expect(r.commands[0]!.words.map((w) => w.text)).toEqual(["echo", "a"]);
  });

  it("重定向缺目标 → uncertain", () => {
    expect(parseCommand("echo >").uncertain).toBe(true);
  });

  it("读取重定向", () => {
    const r = parseCommand("wc -l < /etc/hosts");
    expect(r.commands[0]!.redirects[0]!.op).toBe("<");
  });
});

describe("注释与杂项", () => {
  it("行首注释跳过", () => {
    const r = parseCommand("# a comment\necho hi");
    expect(names("# a comment\necho hi")).toEqual(["echo"]);
    expect(r.uncertain).toBe(false);
  });

  it("数字词不误判为 fd 前缀", () => {
    expect(parseCommand("head -2 f").commands[0]!.words.map((w) => w.text)).toEqual(["head", "-2", "f"]);
    expect(parseCommand("sleep 5").commands[0]!.words[1]!.text).toBe("5");
  });

  it("孤立的 $ 是字面字符", () => {
    const r = parseCommand("echo $ x");
    expect(r.uncertain).toBe(false);
    expect(r.commands[0]!.words.map((w) => w.text)).toEqual(["echo", "$", "x"]);
  });

  it("特殊参数 $@ $# 标 uncertain", () => {
    expect(parseCommand("echo $@").uncertain).toBe(true);
    expect(parseCommand("echo $#").uncertain).toBe(true);
  });
});
