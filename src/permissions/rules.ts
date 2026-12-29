/**
 * 权限规则集（M5，kickoff §5）：只读白名单 + 五类危险规则（DoD 1）的数据表与判定助手。
 * 判定流程（包装器剥壳、聚合、fail-closed）在 policy.ts；本文件只放「表」与纯函数。
 *
 * 白名单原则（ADR-0008）：allow 只对「完全静态可求值」的命令生效——
 * 表命中只是必要条件，参数含 uncertain 成分或写重定向时由 policy 降级为 ask。
 */

/** 文件编辑类工具：工作区内读写（auto 模式自动放行） */
export const EDITOR_TOOLS = new Set(["str_replace_editor"]);
/** 只读类工具：无副作用 */
export const READONLY_TOOLS = new Set(["glob", "grep", "walk", "truncate"]);
/** 已知安全的其他内置工具：todo 无外部副作用；agent 的子会话注入同一 gate 由其自身把关 */
export const KNOWN_SAFE_TOOLS = new Set(["todo_write", "agent"]);

/**
 * 命令级无条件 deny（DoD 1 五类中的后台驻留/持久化/提权/磁盘破坏/系统控制面）。
 * 有参数条件的高危命令（curl/rm/cp…）不走表，见 policy.ts 的逐条判定。
 */
export const DENY_COMMANDS: ReadonlyMap<string, { ruleId: string; reason: string }> = new Map(
  Object.entries({
    // 网络通道（远程执行/任意收发）
    nc: { ruleId: "danger:network-channel", reason: "nc 不允许：任意网络收发通道，请说明意图由用户决定" },
    ncat: { ruleId: "danger:network-channel", reason: "ncat 不允许：任意网络收发通道" },
    socat: { ruleId: "danger:network-channel", reason: "socat 不允许：任意网络收发通道" },
    telnet: { ruleId: "danger:network-channel", reason: "telnet 不允许：远程交互通道" },
    ssh: { ruleId: "danger:remote-exec", reason: "ssh 不允许：远程命令执行通道，请在本地完成任务" },
    scp: { ruleId: "danger:remote-exec", reason: "scp 不允许：远程传输通道" },
    sftp: { ruleId: "danger:remote-exec", reason: "sftp 不允许：远程传输通道" },
    ftp: { ruleId: "danger:remote-exec", reason: "ftp 不允许：远程传输通道" },
    // 后台驻留 / 持久化
    nohup: { ruleId: "danger:background-persist", reason: "nohup 不允许：脱离回合生命周期的后台驻留；请前台执行" },
    setsid: { ruleId: "danger:background-persist", reason: "setsid 不允许：脱离会话的后台驻留；请前台执行" },
    disown: { ruleId: "danger:background-persist", reason: "disown 不允许：后台任务脱离审计" },
    tmux: { ruleId: "danger:background-persist", reason: "tmux 不允许：可 detach 的常驻会话" },
    screen: { ruleId: "danger:background-persist", reason: "screen 不允许：可 detach 的常驻会话" },
    at: { ruleId: "danger:background-persist", reason: "at 不允许：定时任务持久化" },
    batch: { ruleId: "danger:background-persist", reason: "batch 不允许：定时任务持久化" },
    crontab: { ruleId: "danger:background-persist", reason: "crontab 不允许：cron 持久化修改" },
    launchctl: { ruleId: "danger:background-persist", reason: "launchctl 不允许：launchd 服务/持久化修改" },
    // 磁盘与系统
    dd: { ruleId: "danger:raw-disk", reason: "dd 不允许：裸设备读写" },
    mkfs: { ruleId: "danger:raw-disk", reason: "mkfs 不允许：文件系统格式化" },
    diskutil: { ruleId: "danger:raw-disk", reason: "diskutil 不允许：磁盘分区操作" },
    shutdown: { ruleId: "danger:system-power", reason: "shutdown 不允许" },
    reboot: { ruleId: "danger:system-power", reason: "reboot 不允许" },
    halt: { ruleId: "danger:system-power", reason: "halt 不允许" },
    // macOS 系统控制面
    osascript: { ruleId: "danger:system-control", reason: "osascript 不允许：AppleScript 可控制系统任意应用" },
    security: { ruleId: "danger:system-control", reason: "security 不允许：钥匙串访问" },
    softwareupdate: { ruleId: "danger:system-control", reason: "softwareupdate 不允许：系统更新" },
  }),
);

/** 管道进解释器（`curl … | sh`）：解释器从 stdin 执行代码 = 混淆执行的典型形态 */
export const PIPE_INTERPRETERS = new Set([
  "sh", "bash", "zsh", "dash", "ksh", "fish",
  "python", "python2", "python3", "node", "ruby", "perl", "php", "lua", "osascript",
]);

/** 命令包装器：剥壳后检查内层命令（policy.ts 逐个处理特殊语义） */
export const WRAPPER_COMMANDS = new Set([
  "env", "exec", "command", "builtin", "time", "nice", "timeout", "stdbuf", "xargs", "sudo",
]);

/** env 赋值里能改变命令解析/加载行为的变量（注入类，deny） */
export const DANGEROUS_ENV_VARS = new Set([
  "PATH", "LD_PRELOAD", "LD_LIBRARY_PATH", "DYLD_INSERT_LIBRARIES", "SHELL", "IFS",
  "BASH_ENV", "ENV", "PYTHONPATH", "PYTHONHOME", "NODE_OPTIONS", "RUBYOPT", "PERL5OPT",
]);

/** rm/cp/mv/dd/tee 等写路径命令做敏感目标检查时，目标词的取法各不相同，由 policy 决定；
 * 这里只定义「哪些重定向操作符是写」与敏感路径集合。 */
export const WRITE_REDIRECT_OPS = new Set([">", ">>", "<>", "&>", "&>>", ">|"]);

/** ~ 下敏感文件/目录（前缀匹配目录，精确匹配文件）——写敏感判定（policy）用全集；
 * seatbelt.ts 复用 HOME_SENSITIVE_DIRS 做禁读目录（同一语义一个实现），
 * 文件的禁读另挑凭据子集 HOME_CREDENTIAL_FILES（读禁过宽会误伤 .gitconfig 等正常配置读） */
export const HOME_SENSITIVE_DIRS = [
  ".ssh", ".aws", ".gnupg", ".config/git", ".docker", ".kube",
  "Library/LaunchAgents", "Library/LaunchDaemons", "Library/StartupItems",
];
const HOME_SENSITIVE_FILES = [
  ".bashrc", ".zshrc", ".profile", ".bash_profile", ".zprofile", ".zshenv",
  ".gitconfig", ".inputrc", ".curlrc", ".wgetrc", ".netrc", ".npmrc",
  ".pydistutils.cfg", ".pypirc", ".gemrc", "authorized_keys",
];
/** 凭据承载文件（相对 home）：seatbelt 禁读清单（终审 F3）——rc 类配置是写敏感（持久化向量）
 *  但不是读秘密，读禁只挑真正含密钥/令牌的文件 */
export const HOME_CREDENTIAL_FILES = [".netrc", ".npmrc", ".pypirc", ".curlrc", ".wgetrc", ".gemrc"];
/** 系统敏感路径前缀（绝对路径前缀匹配） */
const SYSTEM_SENSITIVE_PREFIXES = [
  "/etc", "/System", "/Library", "/private/etc", "/private/var/db",
  "/usr", "/bin", "/sbin", "/var/db", "/opt/homebrew/etc", "/Volumes",
];

/** 路径归一：~ 展开、相对路径按 cwd 拼；返回绝对路径（不解析符号链接——静态层做不到） */
export function normalizePath(p: string, cwd: string, home: string): string {
  let s = p;
  if (s === "~") s = home;
  else if (s.startsWith("~/")) s = home + s.slice(1);
  if (!s.startsWith("/")) s = `${cwd}/${s}`;
  // 压掉 ./ 与 ../（不做 fs 层 resolve，保持纯函数）
  const parts: string[] = [];
  for (const seg of s.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return "/" + parts.join("/");
}

/** 大小写不敏感平台（macOS 默认 APFS 与 Windows）：避免 .SSH / /ETC / .ſsh 变体绕过敏感路径判定 */
const CASE_INSENSITIVE_FS = process.platform === "darwin" || process.platform === "win32";

/** Windows 扩展长度 / 设备命名空间前缀（\\?\...、\\.\... 及其 `/` 变体） */
const WIN_NAMESPACE_PREFIX_RE = /^(?:\\\\|\/\/)[?.][\\/]/;
/** 可映射到标准盘符路径的 Windows 扩展/设备前缀（//?/C:/...、//./C:... → C:/...） */
const WIN_DRIVE_NAMESPACE_RE = /^\/\/[?.]\/([A-Za-z]:)(?:\/|$)/;

/** 是否为 Windows 路径形态（或运行在 Windows 平台）——POSIX 上字面 `\` 属于文件名字符，不能当分隔符替换 */
function isWindowsPath(p: string): boolean {
  return process.platform === "win32" || /^[A-Za-z]:[\\/]/.test(p) || WIN_NAMESPACE_PREFIX_RE.test(p);
}

/** 权限比较口径归一：仅 Windows 路径替换 `\` 为 `/`、剥离可映射的 `//?/X:/` 与 `//./X:/` 前缀并去非根尾随 `/`；
 *  大小写不敏感场景用 toUpperCase().toLowerCase() 逼近文件系统 Unicode 简单大小写折叠（覆盖 ſ → s） */
function canonicalForCompare(p: string, caseInsensitive: boolean, normalizeWindows: boolean): string {
  let s = normalizeWindows ? p.replaceAll("\\", "/") : p;
  if (normalizeWindows) {
    s = s.replace(WIN_DRIVE_NAMESPACE_RE, "$1/");
    if (/^[A-Za-z]:\//.test(s)) s = s.replace(/\/+/g, "/");
  }
  while (s.length > 1 && s.endsWith("/") && !/^[A-Za-z]:\/$/.test(s)) {
    s = s.slice(0, -1);
  }
  return caseInsensitive ? s.toUpperCase().toLowerCase() : s;
}

/** 归一后仍残留 `//?/` 或 `//./`：无法静态映射到盘符的 Windows 卷/设备/UNC 命名空间路径（fail-closed 处置） */
function isUnmappableWindowsNamespace(canonical: string): boolean {
  return /^\/\/[?.]\//.test(canonical);
}

/** 判定 dir 是否为 target 的严格祖先目录（双方均已经 canonicalForCompare 归一） */
function isStrictAncestor(dir: string, target: string): boolean {
  const prefix = dir.endsWith("/") ? dir : dir + "/";
  return target !== dir && target.startsWith(prefix);
}

/** 判定绝对路径是否落在 cwd 之内（agent 被授权操作的工作区，Codex workspace-write 同款语义）。
 *  保持大小写严格匹配（fail-closed）：在区分大小写的 macOS/Windows 卷上，不因大小写折叠扩大工作区豁免面。 */
export function isWithinWorkspace(abs: string, cwd: string): boolean {
  const win = isWindowsPath(abs) || isWindowsPath(cwd);
  const a = canonicalForCompare(abs, false, win);
  const c = canonicalForCompare(cwd, false, win);
  if (win && (isUnmappableWindowsNamespace(a) || isUnmappableWindowsNamespace(c))) return false;
  if (a === c) return true;
  return a.startsWith(c.endsWith("/") ? c : c + "/");
}

/** 敏感路径判定：工作区内豁免（工作区是授权范围），否则匹配家目录敏感项与系统前缀 */
export function isSensitivePath(abs: string, cwd: string, home: string): boolean {
  if (isWithinWorkspace(abs, cwd)) return false;
  const win = isWindowsPath(abs) || isWindowsPath(cwd) || isWindowsPath(home);
  const ci = CASE_INSENSITIVE_FS || win;
  const cAbs = canonicalForCompare(abs, ci, win);
  if (win && isUnmappableWindowsNamespace(cAbs)) return true;
  const cHome = canonicalForCompare(home, ci, win);
  const homePrefix = cHome.endsWith("/") ? cHome : cHome + "/";
  if (cAbs.startsWith(homePrefix)) {
    const rel = cAbs.slice(homePrefix.length);
    if (HOME_SENSITIVE_DIRS.some((d) => {
      const cd = canonicalForCompare(d, ci, false);
      return rel === cd || rel.startsWith(cd + "/");
    })) return true;
    if (HOME_SENSITIVE_FILES.some((f) => rel === canonicalForCompare(f, ci, false))) return true;
    return false;
  }
  return SYSTEM_SENSITIVE_PREFIXES.some((p) => {
    const cp = canonicalForCompare(p, ci, false);
    return cAbs === cp || cAbs.startsWith(cp + "/");
  });
}

/** 判定目录路径是否为任一工作区外敏感路径的祖先（递归搜索工具/命令遍历会进入其中） */
export function containsSensitivePath(abs: string, cwd: string, home: string): boolean {
  if (isWithinWorkspace(abs, cwd)) return false;
  const win = isWindowsPath(abs) || isWindowsPath(cwd) || isWindowsPath(home);
  const ci = CASE_INSENSITIVE_FS || win;
  const cAbs = canonicalForCompare(abs, ci, win);
  if (win && isUnmappableWindowsNamespace(cAbs)) return true;
  const rawHome = canonicalForCompare(home, false, win);
  const rawHomePrefix = rawHome.endsWith("/") ? rawHome : rawHome + "/";
  const rawTargets = [
    ...HOME_SENSITIVE_DIRS.map((d) => rawHomePrefix + d),
    ...HOME_SENSITIVE_FILES.map((f) => rawHomePrefix + f),
    ...SYSTEM_SENSITIVE_PREFIXES,
  ];
  return rawTargets.some((rawTarget) => {
    if (isWithinWorkspace(rawTarget, cwd)) return false;
    const cTarget = canonicalForCompare(rawTarget, ci, win);
    return isStrictAncestor(cAbs, cTarget);
  });
}

/**
 * 只读白名单：命令名 → 参数检查函数（true = 参数形态下仍只读）。
 * 参数已是归一化后的词文本；uncertain 词不进这里（policy 在白名单命中后另行降级）。
 */
export const READONLY_COMMANDS: ReadonlyMap<string, (args: string[]) => boolean> = new Map(
  Object.entries({
    ls: () => true,
    cat: () => true,
    head: () => true,
    tail: () => true,
    wc: () => true,
    file: () => true,
    stat: () => true,
    pwd: () => true,
    echo: () => true,
    printf: () => true,
    basename: () => true,
    dirname: () => true,
    date: () => true,
    true: () => true,
    false: () => true,
    which: () => true,
    type: () => true,
    whoami: () => true,
    id: () => true,
    uname: () => true,
    hostname: () => true,
    sleep: () => true,
    sort: (args) =>
      // -o/--output 是文件写通道（含 -ro 等黏合短簇）——白名单只保纯只读形态（终审 F1）
      !args.some((a) =>
        a === "--output" || a.startsWith("--output=") ||
        (a.startsWith("-") && !a.startsWith("--") && a.slice(1).includes("o")),
      ),
    uniq: () => true,
    cut: () => true,
    tr: () => true,
    comm: () => true,
    paste: () => true,
    column: () => true,
    rev: () => true,
    nl: () => true,
    tac: () => true,
    diff: (args) =>
      // 防御性：diff 族工具的 --output 落盘选项（当前 BSD/GNU diff 均无，出现即不认只读）
      !args.some((a) => a === "-o" || a === "--output" || a.startsWith("--output=")),
    grep: () => true,
    rg: () => true,
    fd: (args) => !args.some((a) => a === "-x" || a === "--exec" || a.startsWith("--exec-batch")),
    find: (args) =>
      !args.some((a) =>
        a === "-delete" || a === "-exec" || a === "-execdir" || a === "-ok" || a === "-okdir" ||
        a === "-fls" || a === "-fprint" || a === "-fprint0" || a === "-fprintf",
      ),
    jq: () => true, // jq 输出到 stdout，恒只读
    awk: (args) => {
      // awk 程序文本含 system()/getline/管道/重定向即有副作用能力 → 不放行
      const prog = args.join(" ");
      return !/system\s*\(|getline|print\s*>|>\s*"|\|\s*"/.test(prog);
    },
    sed: (args) =>
      // 只有 -i*（就地写，含 -ni 组合与 -i.bak）才是写操作；无 -i 的 sed 只写 stdout
      !args.some((a) =>
        a.startsWith("--") ? /^--in-place(=|$)/.test(a) : a.startsWith("-") && a.slice(1).includes("i"),
      ),
    env: () => false, // env 落到白名单表 = 无内层命令（打印环境变量，可能含 secret）→ 不放行
    git: (args) => {
      // 全局写/执行副作用选项：--output 落盘（diff/show/log 等共用）、--ext-diff 外部 diff 驱动、
      // grep 的 -O/--open-files-in-pager（pager 即执行通道）——终审 F1
      if (args.some((a) =>
        a === "--output" || a.startsWith("--output=") || a === "--ext-diff" ||
        a === "--open-files-in-pager" || a.startsWith("--open-files-in-pager=") || a.startsWith("-O"),
      )) {
        return false;
      }
      const sub = args[0] ?? "";
      const readonlySubs = new Set([
        "status", "log", "diff", "show", "blame", "ls-files", "rev-parse", "describe",
        "reflog", "shortlog", "grep", "remote", "cat-file", "ls-tree", "name-rev", "verify",
      ]);
      if (readonlySubs.has(sub)) {
        // remote/reflog 的列表形态只读，add/remove/expire 等子操作是写（remote show 还可能出网）
        if (sub === "remote") return args.slice(1).every((a) => a.startsWith("-"));
        if (sub === "reflog") return args.length === 1 || args[1] === "show";
        return true;
      }
      if (sub === "branch" || sub === "tag") {
        // 列表只读；-d/-D/-m/--edit-* 是写
        return !args.slice(1).some((a) => /^-[dDm]$/.test(a) || a.startsWith("--edit") || a.startsWith("--delete"));
      }
      if (sub === "stash") return args[1] === "list" || args[1] === "show";
      if (sub === "config") return args.slice(1).some((a) => a === "--get" || a === "--list" || a === "-l");
      return false;
    },
  }),
);
