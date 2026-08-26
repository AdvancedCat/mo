/**
 * bash 命令静态解析器（ADR-0008）。
 *
 * 目标不是实现 bash，而是把「这条命令会运行哪些程序、参数是什么」静态归一化出来，
 * 供权限规则引擎判定。一切无法静态求值的成分（变量、命令替换、here-doc、复合语句、
 * 解析失败）显式标记 uncertain，由策略层 fail-closed 到 ask——uncertain 永不产生 allow。
 *
 * 归一化规则：
 * - 引号拼接：`"r"m` / `r'm'` → 相邻片段合并为单词 rm（混淆检测的基础）
 * - ANSI-C 引用：`$'\x72\x6d'` 解码为 rm
 * - 命令替换（`$(...)` 与反引号）：内容递归解析为独立命令合并进结果（命令替换是执行点，
 *   `echo "$(rm -rf /)"` 里的 rm 必须被看到），同时所在词标 uncertain
 * - 进程替换（`<(...)` `>(...)`）：同上
 * - 子 shell `( ... )`：内容递归解析，命令合并进结果
 *
 * 刻意不做的：变量求值、别名展开、case/if/for 等复合语法（遇到即整体 uncertain）。
 * 解析器的能力边界 = uncertain 兜底，不追求全 bash 语法。
 */

export interface ShellWord {
  /** 归一化后的文本（引号拼接、ANSI-C 解码后；不可求值成分保留原文） */
  text: string;
  /** 含无法静态求值的成分（$VAR、$(...)、反引号等）——规则层据此 fail-closed */
  uncertain: boolean;
}

export interface ShellRedirect {
  /** `>` `>>` `<` `<>` `&>` `2>` `<<`（here-doc）`<<<`（here-string）等 */
  op: string;
  /** 目标词；fd 复制类（`2>&1`）与 here-doc（词法期消费）无目标为 null */
  target: ShellWord | null;
}

export interface SimpleCommand {
  /** `VAR=x` 前缀赋值（值可含 uncertain 标记） */
  assignments: { name: string; value: ShellWord }[];
  /** 命令词（words[0] 为命令名；已剥除赋值前缀） */
  words: ShellWord[];
  redirects: ShellRedirect[];
  /** 命令以 `&` 结尾（后台） */
  background: boolean;
  /** stdin 来自管道（`cat x | sh` 的 sh）——管道进解释器是 M5 危险规则之一 */
  stdinFromPipe: boolean;
}

export interface ShellParseResult {
  commands: SimpleCommand[];
  /** 结构性不确定或任一成分 uncertain：解析失败、复合语句、here-doc、变量展开等 */
  uncertain: boolean;
  /** 输入任意位置存在顶层 `&`（后台执行）——含 `( … ) &` 这种 & 落在空命令上的形态 */
  background: boolean;
  /** 解析失败的粗略原因（诊断与测试用） */
  error?: string;
}

/** 这些关键字之后的语法无法用简单命令建模 → 整体 uncertain（export 污染 PATH 同理） */
const COMPOUND_KEYWORDS = new Set([
  "if", "for", "while", "until", "case", "select", "function",
  "declare", "typeset", "local", "export", "readonly", "let", "[[", "((",
]);

const MAX_SUBSTITUTION_DEPTH = 5;

const isBlank = (c: string) => c === " " || c === "\t";
const isNewline = (c: string) => c === "\n" || c === "\r";

type Token =
  | { kind: "word"; word: ShellWord }
  | { kind: "op"; op: string } // ; && || | & —— 序列/管道/后台操作符
  | { kind: "redirect"; op: string }; // 重定向操作符：目标由 parser 从下一个 word token 取

interface LexerState {
  /** 命令替换/进程替换/子 shell 的内容段：递归解析后合并进最终结果 */
  substitutions: string[];
  /** 当前解析所在递归层数（顶层=1） */
  depth: number;
  uncertain: boolean;
  error?: string;
}

/** 在 s[start] 处找与开括号匹配的闭括号（嵌套计数，跳过引号内的括号） */
function findMatchingParen(s: string, start: number, open: string, close: string): number {
  let level = 0;
  let i = start;
  while (i < s.length) {
    const c = s[i];
    if (c === "'" || c === '"') {
      const j = s.indexOf(c, i + 1);
      if (j === -1) return -1;
      i = j + 1;
      continue;
    }
    if (s.startsWith(open, i)) {
      level++;
      i += open.length;
      continue;
    }
    if (s.startsWith(close, i)) {
      level--;
      if (level === 0) return i;
      i += close.length;
      continue;
    }
    i++;
  }
  return -1;
}

/** 解码 ANSI-C 引用（$'...'）的转义序列；不认识的序列保留原样（宽松解码胜过解析失败） */
function decodeAnsiC(body: string): string {
  const simple: Record<string, string> = {
    n: "\n", t: "\t", r: "\r", "\\": "\\", "'": "'", '"': '"',
    a: "\x07", b: "\b", f: "\f", v: "\v", e: "\x1b",
  };
  let out = "";
  let i = 0;
  while (i < body.length) {
    const c = body[i];
    if (c !== "\\") {
      out += c;
      i++;
      continue;
    }
    const next = body[i + 1];
    if (next === undefined) {
      out += "\\";
      break;
    }
    if (next === "x") {
      const m = /^[0-9a-fA-F]{1,2}/.exec(body.slice(i + 2));
      if (m) {
        out += String.fromCharCode(parseInt(m[0], 16));
        i += 2 + m[0].length;
        continue;
      }
    }
    if (next >= "0" && next <= "7") {
      const m = /^[0-7]{1,3}/.exec(body.slice(i + 1));
      if (m) {
        out += String.fromCharCode(parseInt(m[0], 8));
        i += 1 + m[0].length;
        continue;
      }
    }
    if (simple[next] !== undefined) {
      out += simple[next];
      i += 2;
      continue;
    }
    out += next; // \c 等未知转义：取字面字符
    i += 2;
  }
  return out;
}

class Scanner {
  private i = 0;
  readonly tokens: Token[] = [];

  constructor(
    private readonly s: string,
    private readonly st: LexerState,
  ) {}

  run(): void {
    while (this.i < this.s.length && this.st.error === undefined) {
      const c = this.s[this.i];
      if (c === undefined) break; // 长度守卫已保证，仅为类型收窄
      if (isBlank(c)) {
        this.i++;
        continue;
      }
      if (isNewline(c)) {
        this.tokens.push({ kind: "op", op: ";" }); // 换行 = 序列点
        this.i++;
        continue;
      }
      if (c === "#") {
        // 注释：仅当 # 处于词首位置（上一 token 不是 word——bash 的交互注释语义）
        const prev = this.tokens[this.tokens.length - 1];
        if (!prev || prev.kind !== "word") {
          for (let ch = this.s[this.i]; ch !== undefined && !isNewline(ch); ch = this.s[this.i]) this.i++;
          continue;
        }
      }
      if (c === ";") {
        this.i += this.s.startsWith(";;", this.i) ? 2 : 1; // case 的 ;; 不建模，归序列点
        this.tokens.push({ kind: "op", op: ";" });
        continue;
      }
      if (this.s.startsWith("&&", this.i)) {
        this.i += 2;
        this.tokens.push({ kind: "op", op: "&&" });
        continue;
      }
      if (this.s.startsWith("||", this.i)) {
        this.i += 2;
        this.tokens.push({ kind: "op", op: "||" });
        continue;
      }
      if (this.s.startsWith("|&", this.i)) {
        this.i += 2;
        this.tokens.push({ kind: "op", op: "|" }); // |& = 管道+stderr，按管道处理
        continue;
      }
      if (c === "|") {
        this.i++;
        this.tokens.push({ kind: "op", op: "|" });
        continue;
      }
      if (c === "&") {
        if (this.s.startsWith("&>>", this.i)) {
          this.i += 3;
          this.tokens.push({ kind: "redirect", op: "&>>" });
          continue;
        }
        if (this.s.startsWith("&>", this.i)) {
          this.i += 2;
          this.tokens.push({ kind: "redirect", op: "&>" });
          continue;
        }
        this.i++;
        this.tokens.push({ kind: "op", op: "&" });
        continue;
      }
      if (c === "(") {
        this.scanSubshell();
        continue;
      }
      if (c === ")") {
        this.fail("unexpected ')'"); // 顶层闭括号 = 配对失败或 case 语法，无法建模
        return;
      }
      if ((c === "<" || c === ">") && this.s[this.i + 1] === "(") {
        this.scanWord(); // 词首进程替换（如 `>(cat) file`）
        continue;
      }
      if (c === "<" || c === ">") {
        this.scanRedirect("");
        continue;
      }
      this.scanWord();
    }
  }

  private fail(reason: string): void {
    this.st.error = reason;
    this.st.uncertain = true;
  }

  /** 子 shell：找匹配括号，内容递归解析（经 substitutions 合并），外层只留序列点 */
  private scanSubshell(): void {
    const close = findMatchingParen(this.s, this.i, "(", ")");
    if (close === -1) {
      this.fail("unbalanced '('");
      return;
    }
    this.collectSubstitution(this.s.slice(this.i + 1, close));
    this.tokens.push({ kind: "op", op: ";" });
    this.i = close + 1;
  }

  /** 重定向操作符（fdPrefix 如 "2"，来自 scanWord 攒下的词首纯数字） */
  private scanRedirect(fdPrefix: string): void {
    const two = this.s.slice(this.i, this.i + 2);
    if (two === "<<") {
      this.scanHeredoc(fdPrefix);
      return;
    }
    if (two === "<<<") {
      // here-string：内容可含展开 → 存在即不确定
      this.i += 3;
      this.st.uncertain = true;
      this.tokens.push({ kind: "redirect", op: `${fdPrefix}<<<` });
      return;
    }
    if (two === ">>" || two === "<>" || two === ">&" || two === ">|") {
      this.i += 2;
      this.tokens.push({ kind: "redirect", op: fdPrefix + two });
      return;
    }
    this.i++; // 单字符 < 或 >
    this.tokens.push({ kind: "redirect", op: fdPrefix + this.s[this.i - 1] });
  }

  /** here-doc：读定界词、跳过内容（内容是数据流不解析，但可能喂给解释器 → 整体不确定） */
  private scanHeredoc(fdPrefix: string): void {
    this.i += 2;
    if (this.s[this.i] === "-") this.i++; // <<- 允许前导 tab
    const delimStart = this.i;
    for (let ch = this.s[this.i]; ch !== undefined && !this.isWordBreak(ch); ch = this.s[this.i]) this.i++;
    let delim = this.s.slice(delimStart, this.i);
    if ((delim.startsWith('"') && delim.endsWith('"')) || (delim.startsWith("'") && delim.endsWith("'"))) {
      delim = delim.slice(1, -1);
    }
    this.st.uncertain = true;
    this.tokens.push({ kind: "redirect", op: fdPrefix + "<<" });
    // 跳过定界词所在行的剩余部分
    for (let ch = this.s[this.i]; ch !== undefined && !isNewline(ch); ch = this.s[this.i]) this.i++;
    while (this.i < this.s.length) {
      this.i++; // 越过换行
      const lineEnd = this.s.indexOf("\n", this.i);
      const line = this.s.slice(this.i, lineEnd === -1 ? this.s.length : lineEnd);
      if (line.replace(/^\t+/, "") === delim) {
        this.i = lineEnd === -1 ? this.s.length : lineEnd;
        return;
      }
      if (lineEnd === -1) {
        this.i = this.s.length; // 未闭合 here-doc：内容到底，保持 uncertain
        return;
      }
      this.i = lineEnd;
    }
  }

  /** 词内终止字符：空白、换行、序列/管道/后台操作符、括号与引号（后两者有专门分支） */
  private isWordBreak(c: string): boolean {
    return isBlank(c) || isNewline(c) || ";|&()".includes(c) || c === '"' || c === "'" || c === "\\";
  }

  /** 读一个词：引号拼接归一化、ANSI-C 解码、展开成分标记 uncertain */
  private scanWord(): void {
    const word: ShellWord = { text: "", uncertain: false };
    // 词首纯数字紧跟重定向符 = fd 前缀（`2>` `10>>`），其余是普通数字词
    let fdPrefix = "";
    for (let c = this.s[this.i]; c !== undefined && /[0-9]/.test(c); c = this.s[this.i]) {
      fdPrefix += c;
      this.i++;
    }
    if (fdPrefix !== "" && (this.s[this.i] === "<" || this.s[this.i] === ">")) {
      this.scanRedirect(fdPrefix);
      return;
    }
    word.text += fdPrefix;
    while (this.i < this.s.length) {
      const c = this.s[this.i];
      if (c === undefined) break; // 长度守卫已保证，仅为类型收窄
      if (this.isWordBreak(c) && c !== '"' && c !== "'" && c !== "\\") break;
      if (isBlank(c) || isNewline(c)) break;
      if (c === "'") {
        const close = this.s.indexOf("'", this.i + 1);
        if (close === -1) {
          this.fail("unterminated single quote");
          return;
        }
        word.text += this.s.slice(this.i + 1, close);
        this.i = close + 1;
        continue;
      }
      if (c === '"') {
        if (!this.scanDoubleQuoted(word)) return; // 失败已记录
        continue;
      }
      if (this.s.startsWith("$'", this.i)) {
        const close = this.s.indexOf("'", this.i + 2);
        if (close === -1) {
          this.fail("unterminated $'...'");
          return;
        }
        word.text += decodeAnsiC(this.s.slice(this.i + 2, close));
        this.i = close + 1;
        continue;
      }
      if (c === "\\") {
        // 转义下一字符（行尾续行 \ 吞掉换行）
        const escaped = this.s[this.i + 1];
        if (escaped !== undefined && !isNewline(escaped)) {
          word.text += escaped;
        }
        this.i += 2;
        continue;
      }
      if (c === "`") {
        const close = this.s.indexOf("`", this.i + 1);
        if (close === -1) {
          this.fail("unterminated backtick");
          return;
        }
        this.collectSubstitution(this.s.slice(this.i + 1, close));
        word.text += this.s.slice(this.i, close + 1); // 保留原文：值不可求
        word.uncertain = true;
        this.i = close + 1;
        continue;
      }
      if (c === "$") {
        this.scanDollar(word);
        if (this.st.error !== undefined) return;
        continue;
      }
      if ((c === "<" || c === ">") && this.s[this.i + 1] === "(") {
        // 进程替换（词内任意位置）：内容是执行点
        const close = findMatchingParen(this.s, this.i + 1, "(", ")");
        if (close === -1) {
          this.fail("unbalanced process substitution");
          return;
        }
        this.collectSubstitution(this.s.slice(this.i + 2, close));
        word.text += this.s.slice(this.i, close + 1);
        word.uncertain = true;
        this.i = close + 1;
        continue;
      }
      if (c === "<" || c === ">") break; // 词内裸重定向起点（`echo a>file`）→ 词结束
      word.text += c;
      this.i++;
    }
    if (word.text !== "" || word.uncertain) {
      this.tokens.push({ kind: "word", word });
    }
  }

  /** 双引号段：内部展开标记 uncertain；\" \\ \$ \` 转义 */
  private scanDoubleQuoted(word: ShellWord): boolean {
    this.i++;
    while (this.i < this.s.length) {
      const c = this.s[this.i];
      if (c === '"') {
        this.i++;
        return true;
      }
      if (c === "\\" && '"`$\\'.includes(this.s[this.i + 1] ?? "")) {
        word.text += this.s[this.i + 1];
        this.i += 2;
        continue;
      }
      if (c === "`") {
        const close = this.s.indexOf("`", this.i + 1);
        if (close === -1) {
          this.fail("unterminated backtick in double quotes");
          return false;
        }
        this.collectSubstitution(this.s.slice(this.i + 1, close));
        word.text += this.s.slice(this.i, close + 1);
        word.uncertain = true;
        this.i = close + 1;
        continue;
      }
      if (c === "$") {
        this.scanDollar(word);
        if (this.st.error !== undefined) return false;
        continue;
      }
      word.text += c;
      this.i++;
    }
    this.fail("unterminated double quote");
    return false;
  }

  /** $ 展开家族：$VAR ${...} $((算术)) $(命令)；全部 uncertain，命令替换还递归收集 */
  private scanDollar(word: ShellWord): void {
    const s = this.s;
    const next = s[this.i + 1];
    // 孤立 $（字面义）：后面既非名字/特殊参数字符，也非 ( { 展开起点
    if (next === undefined || !/[A-Za-z0-9_@*#?$!-]|[(}/{]/.test(next)) {
      word.text += "$";
      this.i++;
      return;
    }
    if (next === "(" && s[this.i + 2] === "(") {
      const close = s.indexOf("))", this.i + 3); // 算术展开 $((...))：值不可静态求
      if (close === -1) {
        this.fail("unbalanced $((...))");
        return;
      }
      word.text += s.slice(this.i, close + 2);
      word.uncertain = true;
      this.i = close + 2;
      return;
    }
    if (next === "(") {
      const close = findMatchingParen(s, this.i + 1, "(", ")"); // 命令替换 $(...)
      if (close === -1) {
        this.fail("unbalanced $(...)");
        return;
      }
      this.collectSubstitution(s.slice(this.i + 2, close));
      word.text += s.slice(this.i, close + 1);
      word.uncertain = true;
      this.i = close + 1;
      return;
    }
    if (next === "{") {
      const close = s.indexOf("}", this.i + 2); // ${VAR:-default} 等展开语义不建模
      if (close === -1) {
        this.fail("unbalanced ${...}");
        return;
      }
      word.text += s.slice(this.i, close + 1);
      word.uncertain = true;
      this.i = close + 1;
      return;
    }
    const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(s.slice(this.i + 1));
    if (m) {
      word.text += s.slice(this.i, this.i + 1 + m[0].length);
      word.uncertain = true;
      this.i += 1 + m[0].length;
      return;
    }
    if (/[0-9@*#?$!-]/.test(next)) {
      // 特殊参数（$1 $# $@ $* $? $$ $! $0 $-）：值不可静态求
      word.text += s.slice(this.i, this.i + 2);
      word.uncertain = true;
      this.i += 2;
      return;
    }
    word.text += "$";
    this.i++;
  }

  /** 收集替换段（受递归深度保护） */
  private collectSubstitution(body: string): void {
    if (this.st.depth >= MAX_SUBSTITUTION_DEPTH) {
      this.st.uncertain = true;
      return;
    }
    this.st.substitutions.push(body);
  }
}

/** tokens → SimpleCommand 列表（赋值前缀、重定向目标、后台标记、fd 复制识别） */
function assemble(tokens: Token[]): SimpleCommand[] {
  const commands: SimpleCommand[] = [];
  const empty = (): SimpleCommand => ({ assignments: [], words: [], redirects: [], background: false, stdinFromPipe: false });
  let cur = empty();
  let prevWasPipe = false; // 管道操作符：下一命令 stdin 来自管道
  const flush = () => {
    // 纯赋值行（无命令词且无重定向）不产生执行，不入列；值里的执行点已被替换段覆盖
    if (cur.words.length > 0 || cur.redirects.length > 0) commands.push(cur);
    cur = empty();
  };
  for (let idx = 0; idx < tokens.length; idx++) {
    const t = tokens[idx]!;
    if (t.kind === "word") {
      // NAME=value 前缀赋值：仅当命令词尚未开始时识别（`env A=1 cmd` 的 A=1 是 env 的参数）
      const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(t.word.text);
      if (m && cur.words.length === 0) {
        cur.assignments.push({ name: m[1]!, value: { text: m[2]!, uncertain: t.word.uncertain } });
        continue;
      }
      cur.words.push(t.word);
      continue;
    }
    if (t.kind === "redirect") {
      if (t.op.endsWith("<<") && !t.op.endsWith("<<<")) {
        cur.redirects.push({ op: t.op, target: null }); // here-doc：目标在词法期消费
        continue;
      }
      const nxt = tokens[idx + 1];
      if (!nxt || nxt.kind !== "word") {
        // 重定向缺目标（`echo >;`）→ 无法建模，目标按 uncertain 空
        cur.redirects.push({ op: t.op, target: { text: "", uncertain: true } });
        continue;
      }
      idx++;
      // fd 复制（`2>&1` `>&2`）：目标是纯数字且操作符以 >& 结尾 → 无文件目标
      const fdCopy = />&$/.test(t.op) && /^\d+$/.test(nxt.word.text);
      cur.redirects.push({ op: t.op, target: fdCopy ? null : nxt.word });
      continue;
    }
    if (t.op === "&") cur.background = true; // 序列/管道操作符结束当前命令；& 额外标记后台
    if (t.op === "|") prevWasPipe = true;
    flush();
    if (t.op !== "|") prevWasPipe = false;
    else cur.stdinFromPipe = true;
  }
  flush();
  return commands;
}

/**
 * 解析一条 bash 命令字符串：词法扫描（含替换段收集）→ 语法组装 → 替换段递归合并。
 * 任何环节失败都返回 uncertain=true（commands 尽量给出已解析部分），绝不抛异常。
 */
export function parseCommand(input: string, depth = 1): ShellParseResult {
  const st: LexerState = { substitutions: [], depth, uncertain: false };
  if (depth > MAX_SUBSTITUTION_DEPTH) {
    return { commands: [], uncertain: true, background: false, error: "substitution depth exceeded" };
  }
  const scanner = new Scanner(input, st);
  scanner.run();
  let commands = assemble(scanner.tokens);
  // 顶层 & 后台：`sleep 5 &` 挂在命令上，`( … ) &` 挂在被丢弃的空命令上——
  // 统一在 token 层判定，SimpleCommand.background 仅作命令级冗余信息
  let background = scanner.tokens.some((t) => t.kind === "op" && t.op === "&");

  // 复合关键字（if/for/export…）：其后的词不可按简单命令信任 → 整体 uncertain
  for (const cmd of commands) {
    if (COMPOUND_KEYWORDS.has(cmd.words[0]?.text ?? "")) {
      st.uncertain = true;
      break;
    }
  }

  // 替换段（命令替换/进程替换/子 shell）递归解析，命令合并；不确定与后台语义向上传播
  for (const body of st.substitutions) {
    const sub = parseCommand(body, depth + 1);
    commands = commands.concat(sub.commands);
    if (sub.uncertain) st.uncertain = true;
    if (sub.background) background = true;
  }

  const anyUncertain =
    st.uncertain ||
    commands.some(
      (c) =>
        c.words.some((w) => w.uncertain) ||
        c.redirects.some((r) => {
          if (r.op.endsWith("<<")) return false; // here-doc 的不确定已记入 st.uncertain
          if (r.target === null) return false; // fd 复制（`2>&1`）：无文件目标，无妨
          return r.target.uncertain;
        }) ||
        c.assignments.some((a) => a.value.uncertain),
    );
  return st.error === undefined
    ? { commands, uncertain: anyUncertain, background }
    : { commands, uncertain: anyUncertain, background, error: st.error };
}

/** 便捷取命令名（第一个词）；无命令词返回 null */
export function commandName(cmd: SimpleCommand): string | null {
  return cmd.words[0]?.text ?? null;
}
