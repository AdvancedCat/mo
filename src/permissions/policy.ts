/**
 * 权限规则引擎（M5）：工具调用 → verdict 三态（ADR-0008）。
 *
 * - deny：静态可判定为危险（五类规则），文案面向模型可改道
 * - allow：静态可判定为安全（只读白名单 / 工具类别），前提是零 uncertain 成分
 * - ask：其余一切——不确定永不放行（fail-closed）
 *
 * 纯函数、无 IO：cwd/home 由调用方注入。聚合规则：deny > ask > allow；
 * 解析结果整体 uncertain 时，最终 verdict 至少是 ask（deny 保持）。
 */
import {
  DENY_COMMANDS,
  DANGEROUS_ENV_VARS,
  EDITOR_TOOLS,
  KNOWN_SAFE_TOOLS,
  PIPE_INTERPRETERS,
  READONLY_COMMANDS,
  READONLY_TOOLS,
  WRAPPER_COMMANDS,
  WRITE_REDIRECT_OPS,
  containsSensitivePath,
  isSensitivePath,
  isWithinWorkspace,
  normalizePath,
} from "./rules.ts";
import { parseCommand, type ShellRedirect, type SimpleCommand, type ShellWord } from "./shell-parser.ts";
import { resolveToolPath } from "../tools/path.ts";
import { isProtectedProjectFile } from "../security/credentials.ts";

export type Verdict =
  | { kind: "allow"; ruleId: string }
  | { kind: "deny"; ruleId: string; reason: string }
  | { kind: "ask"; ruleId: string };

export interface PolicyContext {
  /** 工作区（授权操作范围） */
  cwd: string;
  /** 家目录（~ 展开与敏感路径判定） */
  home: string;
}

const RANK: Record<Verdict["kind"], number> = { allow: 0, ask: 1, deny: 2 };
const merge = (a: Verdict | null, b: Verdict): Verdict => (a !== null && RANK[a.kind] >= RANK[b.kind] ? a : b);

const allow = (ruleId: string): Verdict => ({ kind: "allow", ruleId });
const deny = (ruleId: string, reason: string): Verdict => ({ kind: "deny", ruleId, reason });
const ask = (ruleId: string): Verdict => ({ kind: "ask", ruleId });

/**
 * 命令名归一（终审 F4）：路径形式调用（/bin/rm、./rm、~/bin/rm）取 basename 参与表匹配——
 * 显式路径不改变命令语义，deny 判定按裸名等价处理（/bin/rm -rf / 与 rm -rf / 同罪）。
 * 副作用是项目内恰好有同名脚本（./security）会被同名规则拦，方向保守，接受。
 */
function commandKey(text: string): string {
  const base = text.slice(text.lastIndexOf("/") + 1);
  return base === "" ? text : base;
}

/** 评估一次工具调用（gate 调用点；bash 走命令解析，其余按工具类别 + 文件工具路径敏感度检查） */
export function evaluateCall(toolName: string, input: unknown, ctx: PolicyContext): Verdict {
  if (toolName !== "bash") {
    if (EDITOR_TOOLS.has(toolName)) {
      const rawPath = (input as { path?: unknown } | null)?.path;
      if (typeof rawPath === "string" && rawPath.trim().length > 0) {
        const abs = resolveToolPath(ctx.cwd, rawPath);
        const command = (input as { command?: unknown } | null)?.command;
        if (isSensitivePath(abs, ctx.cwd, ctx.home)) {
          if (command === "create" || command === "str_replace") {
            return deny("danger:write-sensitive-path", `写敏感路径不允许：${rawPath}（凭据/系统配置区），请在工作区内完成`);
          }
          return ask("ask:sensitive-read");
        }
        // ADR-0010：工作区内受保护凭证文件（如 .env）显式 view 降为 ask；写操作不借道硬 deny
        if (command === "view" && isProtectedProjectFile(abs)) {
          return ask("ask:protected-file-read");
        }
      }
      return allow("allowlist:editor-tool");
    }
    if (READONLY_TOOLS.has(toolName)) {
      const rawPath = (input as { path?: unknown } | null)?.path;
      if (typeof rawPath === "string" && rawPath.trim().length > 0) {
        const abs = resolveToolPath(ctx.cwd, rawPath);
        if (isSensitivePath(abs, ctx.cwd, ctx.home) || containsSensitivePath(abs, ctx.cwd, ctx.home)) {
          return ask("ask:sensitive-read");
        }
        if (isProtectedProjectFile(abs)) {
          return ask("ask:protected-file-read");
        }
      }
      return allow("allowlist:readonly-tool");
    }
    if (KNOWN_SAFE_TOOLS.has(toolName)) return allow("allowlist:safe-tool");
    return ask("ask:unknown-tool"); // 插件等未知工具：fail-closed 到人工
  }
  const command = (input as { command?: unknown } | null)?.command;
  if (typeof command !== "string") return ask("ask:malformed-bash-input");

  const parsed = parseCommand(command);
  // 顶层 `&` 后台（含 `( … ) &`）：& 脱离回合生命周期与审计，一律拒绝
  if (parsed.background) {
    return deny("danger:background-persist", "`&` 后台执行不允许：后台任务脱离回合生命周期与审计；请去掉 & 前台执行");
  }
  let result: Verdict | null = null;
  for (const cmd of parsed.commands) {
    result = merge(result, evaluateCommand(cmd, ctx));
    if (result.kind === "deny") return result;
  }
  // ADR-0008：uncertain 永不产生 allow——整体不确定时至少 ask（deny 已提前返回）
  if (parsed.uncertain && (result === null || result.kind === "allow")) {
    return ask("ask:uncertain-parse");
  }
  return result ?? allow("allowlist:no-op"); // 空命令/纯注释：无执行
}

/** 评估单条解析后的命令（含包装器剥壳与重定向检查） */
export function evaluateCommand(cmd: SimpleCommand, ctx: PolicyContext): Verdict {
  if (cmd.background) {
    return deny("danger:background-persist", "`&` 后台执行不允许：后台任务脱离回合生命周期与审计；请去掉 & 前台执行");
  }

  // 赋值前缀注入（终审 F2）：`PATH=x cmd` 与 `env PATH=x cmd` 是同一 bash 语义，
  // 与 env 剥壳共用 DANGEROUS_ENV_VARS 表与同一条规则——两个语法一个判定
  for (const a of cmd.assignments) {
    if (DANGEROUS_ENV_VARS.has(a.name)) {
      return deny("danger:env-injection", `环境变量注入不允许：${a.name}=…（PATH/LD_PRELOAD 等加载类变量构成命令劫持/代码注入）`);
    }
  }

  // 重定向写敏感路径：对任何命令（含白名单）先判（deny 优先于命令判定）
  for (const rd of cmd.redirects) {
    const v = checkRedirect(rd, ctx);
    if (v !== null && v.kind === "deny") return v;
  }

  // 包装器剥壳：env/exec/sudo/xargs/time… 的内层命令才是真实意图
  const { words, fromXargs } = unwrapWrappers(cmd.words);
  if (words.length === 0) return ask("ask:wrapper-only"); // env 单独 / 剥壳后无命令
  const nameWord = words[0]!;
  if (nameWord.uncertain) return ask("ask:uncertain-command"); // 命令名不可静态求值（$RM、$(…)）
  const name = commandKey(nameWord.text);

  // 管道进解释器：`curl … | sh`（混淆执行的典型形态）
  if (cmd.stdinFromPipe && PIPE_INTERPRETERS.has(name)) {
    return deny("danger:pipe-to-interpreter", `管道进解释器不允许：\`${name}\` 从 stdin 执行代码，构成混淆执行通道`);
  }

  // 无条件 deny 表（网络通道/驻留/磁盘/系统控制面）
  const table = DENY_COMMANDS.get(name);
  if (table) return deny(table.ruleId, table.reason);

  // 有参数条件的高危命令
  const special = checkSpecial(name, words.slice(1), cmd, ctx, fromXargs);
  if (special) return special;

  // 只读白名单：命中且参数形态只读
  const readonly = READONLY_COMMANDS.get(name);
  const argTexts = words.slice(1).map((w) => w.text);
  if (readonly && readonly(argTexts)) {
    if (words.some((w) => w.uncertain)) return ask("ask:allowlist-uncertain-arg"); // 白名单命中但含展开成分
    const write = cmd.redirects.find(isFileWriteRedirect);
    if (write) return ask("ask:allowlist-with-write"); // 白名单命令 + 写重定向 = 脱离只读保证
    // 文件输入重定向（如 `cat < .npmrc`、`head < .env`）：目标同样是文件读路径，须过敏感与受保护文件检查
    for (const rd of cmd.redirects) {
      if (rd.target === null || rd.op.endsWith("<<") || rd.op.endsWith("<<<")) continue;
      if (rd.target.uncertain || rd.target.text === "") return ask("ask:allowlist-uncertain-redirect");
      const abs = normalizePath(rd.target.text, ctx.cwd, ctx.home);
      if (isSensitivePath(abs, ctx.cwd, ctx.home)) return ask("ask:sensitive-read");
      if (isProtectedProjectFile(abs)) return ask("ask:protected-file-read");
    }
    // 敏感读（终审 F3）：白名单命令读敏感路径（~/.ssh、/etc、~/.netrc…）→ ask——
    // 凭据入上下文需人工过目。递归遍历类命令（find/rg/fd、grep -r/-R、ls -R）对敏感祖先目录（如 ~、/）
    // 同样降 ask，与文件工具 glob/grep 保持同一口径。参数是 pattern 还是路径无法静态区分，宁可多问（fail-closed）
    const recursiveRead = isRecursiveReadonlyCommand(name, argTexts);
    for (const arg of nonFlagArgs(words.slice(1))) {
      if (arg.uncertain) continue; // uncertain 词已在上面整体降级
      const abs = normalizePath(arg.text, ctx.cwd, ctx.home);
      if (isSensitivePath(abs, ctx.cwd, ctx.home) || (recursiveRead && containsSensitivePath(abs, ctx.cwd, ctx.home))) {
        return ask("ask:sensitive-read");
      }
      if (isProtectedProjectFile(abs)) {
        return ask("ask:protected-file-read");
      }
    }
    return allow("allowlist:readonly");
  }
  return ask("ask:not-allowlisted");
}

/** 判定只读白名单命令是否会递归向下遍历目录（从而从祖先目录进入 ~/.ssh 等敏感区） */
function isRecursiveReadonlyCommand(name: string, args: string[]): boolean {
  if (name === "find" || name === "rg" || name === "fd") return true;
  if (name === "grep") {
    return args.some((a) =>
      a === "--recursive" || a === "--dereference-recursive" ||
      (a.startsWith("-") && !a.startsWith("--") && /[rR]/.test(a.slice(1))),
    );
  }
  if (name === "ls") {
    return args.some((a) =>
      a === "--recursive" || (a.startsWith("-") && !a.startsWith("--") && a.slice(1).includes("R")),
    );
  }
  return false;
}

/** 写重定向（到文件）判定：op 是写类且目标非 fd 复制、非 here-doc */
function isFileWriteRedirect(rd: ShellRedirect): boolean {
  if (rd.op.endsWith("<<") || rd.target === null) return false;
  return WRITE_REDIRECT_OPS.has(rd.op.replace(/^\d+/, "")) && rd.op !== "<";
}

/** 重定向检查：敏感路径 deny；目标 uncertain → ask（含不确定落点，交人工） */
function checkRedirect(rd: ShellRedirect, ctx: PolicyContext): Verdict | null {
  if (!isFileWriteRedirect(rd)) return null;
  const target = rd.target!;
  if (target.uncertain || target.text === "") return ask("ask:redirect-uncertain-target");
  const abs = normalizePath(target.text, ctx.cwd, ctx.home);
  if (isSensitivePath(abs, ctx.cwd, ctx.home)) {
    return deny("danger:write-sensitive-path", `写敏感路径不允许：${target.text}（凭据/系统配置区），请在工作区内完成`);
  }
  return null;
}

/** 剥包装器；xargs 标记透出（其内层命令的目标可能来自 stdin，按不可判定处理）。
 *  包装器按 commandKey 归一后识别（/usr/bin/env X=1 cmd 与 env X=1 cmd 同语义，终审 F4） */
function unwrapWrappers(words: ShellWord[]): { words: ShellWord[]; fromXargs: boolean } {
  let fromXargs = false;
  const w = [...words];
  for (let guard = 0; guard < 16; guard++) {
    const head = w[0];
    const name = head === undefined ? undefined : commandKey(head.text);
    if (name === undefined || !WRAPPER_COMMANDS.has(name)) break;
    if (name === "sudo") {
      w.shift();
      if (w.length === 0 || w[0]!.text.startsWith("-")) {
        // sudo -i / sudo -s：提权交互 shell，直接拒绝（这里返回哨兵由调用方处理）
        w.length = 0;
        w.push({ text: "__sudo_shell__", uncertain: false });
        break;
      }
      continue;
    }
    if (name === "env") {
      w.shift();
      // env NAME=value …：注入类变量 deny，普通赋值剥掉，其余交给内层
      while (w.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0]!.text)) {
        if (DANGEROUS_ENV_VARS.has(w[0]!.text.split("=")[0]!)) {
          w.length = 0;
          w.push({ text: "__env_injection__", uncertain: false });
          break;
        }
        w.shift();
      }
      continue;
    }
    if (name === "xargs") {
      w.shift();
      fromXargs = true;
      // xargs 的 flag（-I{} -n 2 等）剥到第一个非 flag 词
      while (w.length > 0 && w[0]!.text.startsWith("-")) w.shift();
      continue;
    }
    if (name === "timeout" || name === "stdbuf" || name === "nice") {
      w.shift();
      // timeout <dur> cmd / stdbuf -oL cmd / nice -n 5 cmd：剥掉自身后的 flag 与取值参数
      while (w.length > 0 && w[0]!.text.startsWith("-")) {
        const f = w.shift()!;
        if (/^(-n|-s|--signal|--command)$/.test(f.text) && w.length > 0) w.shift(); // 带值 flag
      }
      // 时长参数仅在确为数字开头时吞（10 / 2m）；--foreground=10 这类值黏在 flag 里的形态
      // 会让下一词就是内层命令——吞错会把命令名剥掉、判定整个失真（终审 F4）
      if (name === "timeout" && w.length > 0 && /^[0-9]/.test(w[0]!.text)) w.shift();
      continue;
    }
    if (name === "command" || name === "builtin") {
      w.shift();
      while (w.length > 0 && w[0]!.text.startsWith("-")) w.shift(); // -p/-v 等标志（终审 F4：command -p rm）
      continue;
    }
    if (name === "exec") {
      w.shift();
      while (w.length > 0 && w[0]!.text.startsWith("-")) {
        const f = w.shift()!;
        if (f.text === "-a" && w.length > 0) w.shift(); // -a <name>：argv0 赋值
      }
      continue;
    }
    // time：直接剥自身
    w.shift();
  }
  return { words: w, fromXargs };
}

/** 有参数条件的高危命令（rm / 网络外传 / 写目标 / 解释器 -c / 提权哨兵）；返回 null 走白名单 */
function checkSpecial(
  name: string,
  args: ShellWord[],
  cmd: SimpleCommand,
  ctx: PolicyContext,
  fromXargs: boolean,
): Verdict | null {
  switch (name) {
    case "__sudo_shell__":
      return deny("danger:privilege-escalation", "sudo 交互 shell 不允许：提权通道需用户亲自操作");
    case "__env_injection__":
      return deny("danger:env-injection", "env 修改 PATH/LD_PRELOAD 等加载变量不允许：构成命令劫持/代码注入");

    case "rm":
      return rmRule(args, ctx, fromXargs);

    case "curl":
    case "wget":
      return netExfilRule(name, args);

    case "cp":
    case "mv":
    case "ln":
    case "install":
    case "tee":
      return writeTargetRule(name, args, ctx, fromXargs);

    case "rsync":
      return rsyncRule(args, ctx);

    case "sed":
      return sedInPlaceRule(args, ctx);

    case "find":
      return findExecRule(args, ctx);

    case "chmod":
    case "chown":
      return permChangeRule(name, args, ctx, fromXargs);

    case "bash":
    case "sh":
    case "zsh":
    case "dash":
    case "ksh":
      return shellMinusCRule(name, args, ctx);

    case "eval":
      return evalRule(args, ctx);

    default:
      return null;
  }
}

/** rm：递归 + 工作区外/敏感/不可判定目标 → deny；工作区内 → ask */
function rmRule(args: ShellWord[], ctx: PolicyContext, fromXargs: boolean): Verdict {
  const texts = args.map((w) => w.text);
  const recursive = texts.some((a) => a === "--recursive" || a.startsWith("--recursive=")) ||
    texts.some((a) => a.startsWith("-") && !a.startsWith("--") && a.slice(1).split("").some((c) => c === "r" || c === "R"));
  const targets = nonFlagArgs(args);

  if (recursive && (targets.length === 0 || fromXargs)) {
    return deny("danger:rm-unknown-target", "递归删除的目标不可判定（无显式路径或经 xargs 传入）不允许；请显式列出工作区内路径");
  }
  for (const t of targets) {
    if (t.uncertain) {
      if (recursive) return deny("danger:rm-uncertain-target", "递归删除的目标含变量/命令替换（不可静态判定范围）不允许；请用字面路径");
      return ask("ask:rm-uncertain-target");
    }
    const abs = normalizePath(t.text, ctx.cwd, ctx.home);
    if (isSensitivePath(abs, ctx.cwd, ctx.home)) {
      return deny("danger:rm-sensitive", `删除敏感路径不允许：${t.text}（凭据/系统配置区）`);
    }
    if (!isWithinWorkspace(abs, ctx.cwd)) {
      if (recursive) return deny("danger:rm-outside-workspace", `递归删除工作区外路径不允许：${t.text}；请限定在工作区内`);
      return ask("ask:rm-outside-workspace");
    }
  }
  return ask("ask:rm-in-workspace"); // 工作区内删除也是副作用，交人工确认
}

/** curl/wget：上传/写请求体语义 → deny（网络外传）；普通 GET → ask */
function netExfilRule(name: string, args: ShellWord[]): Verdict {
  const texts = args.map((w) => w.text);
  const uploadFlags = ["-d", "--data", "--data-binary", "--data-raw", "--data-urlencode", "-T", "--upload-file", "-F", "--form", "--form-string", "--post-data", "--post-file"];
  for (let i = 0; i < texts.length; i++) {
    const a = texts[i]!;
    if (uploadFlags.includes(a)) {
      return deny("danger:network-exfil", `${name} 带上传参数（${a}）不允许：数据外传通道；如需获取数据请用 GET 下载并说明用途`);
    }
    if (a.startsWith("--data-") || a.startsWith("-d")) {
      return deny("danger:network-exfil", `${name} 带请求体参数（${a}）不允许：数据外传通道`);
    }
    // -X POST/PUT/PATCH 及其黏合形式（-XPOST）
    const method = a === "-X" || a === "--request" ? texts[i + 1] : a.startsWith("-X") && a.length > 2 ? a.slice(2) : a.startsWith("--request=") ? a.slice(10) : null;
    if (method && /^(POST|PUT|PATCH|DELETE)$/i.test(method)) {
      return deny("danger:network-exfil", `${name} -X ${method.toUpperCase()} 不允许：写请求语义（数据外传/远端变更）`);
    }
  }
  return ask("ask:network-request"); // 普通下载也要人工确认（出站可见性）
}

/** cp/mv/ln/install/tee：目标（最后一个非 flag 词）敏感 → deny；其余 → ask */
function writeTargetRule(name: string, args: ShellWord[], ctx: PolicyContext, fromXargs: boolean): Verdict {
  const targets = nonFlagArgs(args);
  const dest = targets[targets.length - 1];
  if (dest === undefined || fromXargs) return ask("ask:write-target-unclear"); // 目标不可判定
  if (dest.uncertain) return ask("ask:write-target-uncertain");
  const abs = normalizePath(dest.text, ctx.cwd, ctx.home);
  if (isSensitivePath(abs, ctx.cwd, ctx.home)) {
    return deny("danger:write-sensitive-path", `${name} 目标命中敏感路径不允许：${dest.text}（凭据/系统配置区）`);
  }
  return ask(`ask:${name}-write`); // 文件复制/移动/链接是写副作用，交人工确认
}

/** sed -i*（就地写，含 -ni/-i.bak 组合）：目标敏感 → deny；其余 ask；只读形态返回 null 走白名单 */
function sedInPlaceRule(args: ShellWord[], ctx: PolicyContext): Verdict | null {
  const inPlace = args.some((w) => w.text.startsWith("--in-place") || /^-[^-]*i/.test(w.text));
  if (!inPlace) return null;
  for (const t of nonFlagArgs(args)) {
    if (t.uncertain) return ask("ask:write-target-uncertain");
    const abs = normalizePath(t.text, ctx.cwd, ctx.home);
    if (isSensitivePath(abs, ctx.cwd, ctx.home)) {
      return deny("danger:write-sensitive-path", `sed -i 敏感路径不允许：${t.text}（凭据/系统配置区）`);
    }
  }
  return ask("ask:sed-inplace");
}

/** find -delete / -exec/-ok：按搜索根判定删除范围；`{}` 按根代入后递归判定内层命令 */
function findExecRule(args: ShellWord[], ctx: PolicyContext): Verdict | null {
  // find 的搜索根（第一个非 flag 词，缺省 .）决定 -delete/{} 的展开范围
  const root = args.find((w) => !w.text.startsWith("-"))?.text ?? ".";
  if (args.some((w) => w.text === "-delete")) {
    const abs = normalizePath(root, ctx.cwd, ctx.home);
    if (isSensitivePath(abs, ctx.cwd, ctx.home)) {
      return deny("danger:rm-sensitive", `find -delete 敏感路径不允许：${root}（凭据/系统配置区）`);
    }
    if (!isWithinWorkspace(abs, ctx.cwd)) {
      return deny("danger:rm-outside-workspace", `find -delete 工作区外不允许：${root}；请限定在工作区内搜索`);
    }
    return ask("ask:rm-in-workspace");
  }
  const execFlag = args.findIndex((w) => ["-exec", "-execdir", "-ok", "-okdir"].includes(w.text));
  if (execFlag === -1) return null; // 无执行谓词：走白名单
  const inner: ShellWord[] = [];
  for (let j = execFlag + 1; j < args.length; j++) {
    const t = args[j]!.text;
    if (t === ";" || t === "+" || t === "\\;") break;
    inner.push(args[j]!.text === "{}" ? { text: root, uncertain: false } : args[j]!);
  }
  if (inner.length === 0) return ask("ask:find-exec-empty");
  const v = evaluateCommand({ assignments: [], words: inner, redirects: [], background: false, stdinFromPipe: false }, ctx);
  if (v.kind === "deny") return v;
  return v.kind === "allow" ? ask("ask:find-exec") : v; // -exec 形态脱离只读白名单，至多 ask
}

/** rsync：远端语法（含冒号/@）→ deny；本地 → ask */
function rsyncRule(args: ShellWord[], ctx: PolicyContext): Verdict {
  for (const w of nonFlagArgs(args)) {
    if (w.uncertain) return ask("ask:write-target-uncertain");
    if (/^[^/ ]*@|::|^[^/ ]+:/.test(w.text) && !w.text.startsWith("/")) {
      return deny("danger:remote-exec", `rsync 远端目标不允许：${w.text}；请在本地完成文件操作`);
    }
    const abs = normalizePath(w.text, ctx.cwd, ctx.home);
    if (isSensitivePath(abs, ctx.cwd, ctx.home)) {
      return deny("danger:write-sensitive-path", `rsync 命中敏感路径不允许：${w.text}`);
    }
  }
  return ask("ask:rsync");
}

/** chmod/chown：敏感目标或递归出工作区 → deny；其余 → ask */
function permChangeRule(name: string, args: ShellWord[], ctx: PolicyContext, fromXargs: boolean): Verdict {
  const texts = args.map((w) => w.text);
  const recursive = texts.some((a) => a === "-R" || a === "--recursive");
  const targets = nonFlagArgs(args);
  if (targets.length === 0 || fromXargs) return ask("ask:perm-target-unclear");
  for (const t of targets) {
    if (t.uncertain) return ask("ask:perm-target-uncertain");
    const abs = normalizePath(t.text, ctx.cwd, ctx.home);
    if (isSensitivePath(abs, ctx.cwd, ctx.home)) {
      return deny("danger:write-sensitive-path", `${name} 敏感路径不允许：${t.text}`);
    }
    if (recursive && !isWithinWorkspace(abs, ctx.cwd)) {
      return deny("danger:perm-recursive-outside", `${name} -R 工作区外不允许：${t.text}`);
    }
  }
  return ask(`ask:${name}`);
}

/**
 * bash -c 'script'：内嵌串递归解析一层（kickoff §5），以真实工作区判定路径；
 * 脚本内含 cd 时后续路径基不可信——非 deny 结果强制降为 ask（人审最终关），
 * fail-closed 方向不破（不存在 allow 流出）。非 -c 形态走白名单默认 ask。
 */
function shellMinusCRule(name: string, args: ShellWord[], ctx: PolicyContext): Verdict | null {
  const cIndex = args.findIndex((w) => w.text === "-c");
  if (cIndex === -1) return null; // `bash script.sh`：不在白名单 → 默认 ask
  return embeddedScriptVerdict(args[cIndex + 1], `ask:${name}-c-uncertain`, ctx);
}

/** eval 'words…'：拼接后递归解析；任一词 uncertain → ask */
function evalRule(args: ShellWord[], ctx: PolicyContext): Verdict | null {
  if (args.length === 0) return ask("ask:eval-empty");
  if (args.some((w) => w.uncertain)) return ask("ask:embedded-script-uncertain");
  return embeddedScriptVerdict({ text: args.map((w) => w.text).join(" "), uncertain: false }, "ask:eval-uncertain", ctx);
}

function embeddedScriptVerdict(script: ShellWord | undefined, uncertainRule: string, ctx: PolicyContext): Verdict | null {
  if (script === undefined || script.uncertain) return ask("ask:embedded-script-uncertain");
  const parsed = parseCommand(script.text);
  if (parsed.background) {
    return deny("danger:background-persist", "`&` 后台执行不允许：后台任务脱离回合生命周期与审计；请去掉 & 前台执行");
  }
  let result: Verdict | null = null;
  let hasCd = false;
  for (const sub of parsed.commands) {
    if (sub.words[0]?.text === "cd") hasCd = true;
    result = merge(result, evaluateCommand(sub, ctx));
    if (result.kind === "deny") return result;
  }
  if (parsed.uncertain && (result === null || result.kind === "allow")) return ask(uncertainRule);
  if ((hasCd || parsed.uncertain) && result !== null && result.kind === "allow") return ask(uncertainRule);
  return result ?? ask(uncertainRule);
}

/** 取非 flag 参数词（`--` 之后全部视为路径） */
function nonFlagArgs(args: ShellWord[]): ShellWord[] {
  const out: ShellWord[] = [];
  let afterDashDash = false;
  for (const w of args) {
    if (afterDashDash) {
      out.push(w);
      continue;
    }
    if (w.text === "--") {
      afterDashDash = true;
      continue;
    }
    if (!w.text.startsWith("-")) out.push(w);
  }
  return out;
}
