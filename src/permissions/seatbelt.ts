/**
 * macOS Seatbelt 系统级沙箱（M5，kickoff §8）：与权限模式正交的执行层强制——
 * 权限决策放行后，越界写/网络仍被 macOS 在进程边界拒绝，失败信息随工具结果回喂模型。
 *
 * 形态：workspace-write 式 profile（工作区 + 系统临时目录可写、家目录敏感区禁读、
 * 其余全盘只读、网络全禁），套在长驻 bash 外层（sandbox-exec -f <profile> bash …），
 * 会话内所有命令（含子进程）自动受限；marker 协议走 stdout 不受影响。
 *
 * 两个真机验证过的坑（详见 M5 notes）：
 * - Seatbelt 的 subpath 按**真实路径**匹配、不解析符号链接：/tmp 实为 /private/tmp，
 *   profile 里必须写 realpath 之后的路径；
 * - `deny file-write*` 连 /dev/null 都禁（shell 重定向标配），需显式放行。
 *
 * 已知边界：sandbox-exec 已被 Apple 标记 deprecated 但仍可用（Codex 同款取舍）；
 * 沙箱划界不划善——allow 范围内的代码仍可做允许范围内的一切。
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOME_CREDENTIAL_FILES, HOME_SENSITIVE_DIRS } from "./rules.ts";
import { sanitizeChildEnv, type CredentialRedactor } from "../security/credentials.ts";

/** 沙箱包装器：bash 工具的 spawn 缝（ToolContext.sandbox 注入） */
export interface SandboxWrapper {
  /** 把原始 argv 包装为沙箱执行的 argv（首元素为可执行文件名） */
  wrap(argv: string[]): string[];
}

export interface SeatbeltOptions {
  /** 工作区（可写范围的锚点） */
  cwd: string;
  /** 家目录（敏感子路径禁读的锚点） */
  home: string;
}

/** 解析真实路径（符号链接展开）；解析失败原样返回——宁可行规则失配也不中断装配 */
function realPath(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/** 生成 Seatbelt profile 文本（SBPL）；顺序即优先级（后写的 deny 覆盖先写的 allow） */
export function buildSeatbeltProfile(opts: SeatbeltOptions): string {
  const lines: string[] = [
    "(version 1)",
    "(allow default)", // 起步全允许（读系统库等），再逐类收紧——deny 全部会让 bash 寸步难行
    // 文件写：默认全禁，仅工作区与系统临时目录可写，/dev/null 显式放行（shell 重定向标配）
    "(deny file-write*)",
    `(allow file-write* (subpath "${realPath(opts.cwd)}"))`,
    `(allow file-write* (subpath "${realPath(tmpdir())}"))`,
    '(allow file-write-data (literal "/dev/null"))',
    '(allow file-write-data (literal "/dev/stderr"))',
    '(allow file-write-data (literal "/dev/stdout"))',
  ];
  // 家目录敏感区禁读（与 rules.ts 的判定同一份清单）：deny 覆盖上面的 allow default
  for (const dir of HOME_SENSITIVE_DIRS) {
    lines.push(`(deny file-read-data (subpath "${realPath(join(opts.home, dir))}"))`);
  }
  // 凭据承载文件禁读（终审 F3）：~/.netrc/.npmrc 等——目录清单盖不住的单文件，
  // 与 HOME_SENSITIVE_DIRS 同出 rules.ts（同一语义一个实现）；rc 类配置不在此列（读禁过宽误伤正常配置读）
  for (const f of HOME_CREDENTIAL_FILES) {
    lines.push(`(deny file-read-data (literal "${realPath(join(opts.home, f))}"))`);
  }
  // 网络全禁（含 DNS——真机验证 curl 直接解析失败）
  lines.push("(deny network*)");
  return lines.join("\n") + "\n";
}

/** 验证 sandbox-exec 可用（缺席/失败时装配层明确报错，不静默降级） */
export function checkSeatbeltAvailable(redactor?: CredentialRedactor): void {
  const r = spawnSync("sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"], {
    env: sanitizeChildEnv(process.env, redactor),
    stdio: "ignore",
  });
  if (r.error !== undefined || r.status !== 0) {
    throw new Error(
      `--sandbox seatbelt 不可用：sandbox-exec 调用失败（${r.error?.message ?? `exit ${r.status}`}）。Seatbelt 仅支持 macOS，且系统策略可能禁用了 sandbox-exec`,
    );
  }
}

export class SeatbeltSandbox implements SandboxWrapper {
  readonly profileFile: string;

  constructor(opts: SeatbeltOptions) {
    // profile 落在系统临时目录（会话级一次性文件；OS 定期清理 tmp，不做生命周期管理）
    const dir = mkdtempSync(join(tmpdir(), "mo-seatbelt-"));
    this.profileFile = join(dir, "profile.sb");
    writeFileSync(this.profileFile, buildSeatbeltProfile(opts));
  }

  wrap(argv: string[]): string[] {
    return ["sandbox-exec", "-f", this.profileFile, ...argv];
  }
}
