/**
 * 已知凭证保护单一实现（ADR-0010，遵循验证三律 3「同一语义只有一个实现」）。
 *
 * 职责收敛为四块：
 * 1. 受保护项目文件判定（isProtectedProjectFile）：供 walk 隐式跳过与 policy 显式读降 ask 共用；
 * 2. 已知凭证登记表与字面量脱敏（CredentialRedactor）：副本深拷贝脱敏 + 流式尾部缓冲脱敏；
 * 3. 子进程环境净化（sanitizeChildEnv）：按凭据名黑名单 + 按已登记值精准剔除，保住工具链；
 * 4. 旧日志只读预检（inspectTraceForCredentials）：复用容错读取，在任何写盘/恢复前拦截含凭证日志。
 *
 * 威胁模型：防意外暴露，不防主动编码/分片对抗（详见 ADR-0010）。
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseDotEnv } from "../env.ts";
import { readEventFileTolerant } from "../core/event-log.ts";
import type { SessionStartData } from "../core/types.ts";

/** 统一脱敏占位符 */
export const REDACTED_PLACEHOLDER = "[REDACTED]";

/** 写入 session/start.credentialProtection 的策略版本号（不存任何凭证本身） */
export const CREDENTIAL_PROTECTION_VERSION = 1;

/** 运行时显式传入 / 受支持 API key 的最小登记长度 */
const MIN_RUNTIME_CREDENTIAL_LENGTH = 4;
/** 从通用环境变量与项目 .env* 发现的凭据最小登记长度（防 PORT=3000 / DEBUG=true 误伤源码） */
const MIN_DISCOVERED_CREDENTIAL_LENGTH = 8;

/** mo 直接消费的运行时 API key 环境变量 */
export const RUNTIME_API_KEY_ENVS = [
  "MO_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_API_KEY",
] as const;

const RUNTIME_API_KEY_SET = new Set<string>(RUNTIME_API_KEY_ENVS);

/** 允许隐式搜索与直接读取的环境变量模板文件（与 scripts/check-repo-hygiene.mjs 同口径） */
const ALLOWED_ENV_TEMPLATES = new Set([
  ".env.example",
  ".env.sample",
  ".env.template",
  ".env.dist",
]);

/** 项目内常见的凭据/私钥文件名（小写比较） */
const PROTECTED_EXACT_NAMES = new Set([
  ".npmrc",
  ".netrc",
  ".pypirc",
  ".curlrc",
  ".wgetrc",
  ".gemrc",
  "id_rsa",
  "id_ed25519",
  "id_ecdsa",
  "id_dsa",
]);

/** 私钥/证书包常见后缀（小写比较） */
const PROTECTED_EXTENSIONS = [".pem", ".key", ".p12", ".pfx"] as const;

/** 明显属于配置/计数/公钥而非秘密的环境变量名（排除误伤） */
const NON_SECRET_ENV_NAME_RE =
  /(?:^|_)(?:PUBLIC_?KEY|TOKEN_?(?:LIMIT|COUNT|BUDGET|SIZE|MAX)|MAX_?TOKENS?|COMPACT_?AT_?TOKENS?|KEEP_?CHARS?)(?:$|_)/i;

/** 命中凭据语义的环境变量名模式 */
const CREDENTIAL_ENV_NAME_RE =
  /(?:^|_)(?:API_?KEY|APIKEY|AUTH_?TOKEN|ACCESS_?TOKEN|REFRESH_?TOKEN|SECRET_?KEY|PRIVATE_?KEY|CLIENT_?SECRET|ACCESS_?KEY_?ID|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|CREDENTIALS)(?:$|_)/i;

/** 提取路径最后一段并按 Unicode 简单大小写折叠归一（与 permissions/rules.ts 同口径） */
function normalizedBaseName(filePathOrName: string): string {
  const trimmed = filePathOrName.replace(/[\\/]+$/, "");
  const slash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  const base = slash === -1 ? trimmed : trimmed.slice(slash + 1);
  return base.toUpperCase().toLowerCase();
}

/** 是否为受保护的 .env / .env.* 文件（放行 .env.example 等模板） */
export function isProtectedDotEnvFile(filePathOrName: string): boolean {
  const base = normalizedBaseName(filePathOrName);
  if (base === ".env") return true;
  if (base.startsWith(".env.")) return !ALLOWED_ENV_TEMPLATES.has(base);
  return false;
}

/**
 * 判定路径/文件名是否属于受保护项目凭证文件。
 * 独立于 permissions/rules.ts 的 isSensitivePath：
 * - walk.ts 用它做隐式遍历跳过；
 * - policy.ts 用它把显式读取降为 ask（不触发写/删硬 deny，也不拖累工作区默认搜索）。
 */
export function isProtectedProjectFile(filePathOrName: string): boolean {
  const base = normalizedBaseName(filePathOrName);
  if (base.length === 0) return false;
  if (isProtectedDotEnvFile(base)) return true;
  if (PROTECTED_EXACT_NAMES.has(base)) return true;
  return PROTECTED_EXTENSIONS.some((ext) => base.length > ext.length && base.endsWith(ext));
}

/** 判定环境变量名是否代表凭证（用于登记表收集与子进程环境净化） */
export function isCredentialEnvName(name: string): boolean {
  if (RUNTIME_API_KEY_SET.has(name)) return true;
  if (NON_SECRET_ENV_NAME_RE.test(name)) return false;
  return CREDENTIAL_ENV_NAME_RE.test(name);
}

/** 命令行参数报错脱敏：在凭证登记表建立前就防住 `--api-key=secret` 类未知参数回显 */
export function redactArgToken(arg: string): string {
  return arg.replace(
    /^(--?[a-z0-9_-]*(?:key|token|secret|password|passwd|credential|auth)[a-z0-9_-]*)=.+$/i,
    `$1=${REDACTED_PLACEHOLDER}`,
  );
}

/** 提取 URL 中内嵌认证的密码段（含原文与 percent-decoded 形态） */
export function extractUrlCredentials(rawUrl: string): string[] {
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.password) return [];
    const out = [parsed.password];
    try {
      const decoded = decodeURIComponent(parsed.password);
      if (decoded !== parsed.password) out.push(decoded);
    } catch {
      // 非法百分号编码忽略
    }
    return out.filter((s) => s.length >= MIN_RUNTIME_CREDENTIAL_LENGTH);
  } catch {
    return [];
  }
}

/** 只读扫描给定目录顶层的受保护 .env* 文件，按凭据名模式与最小长度收集已知凭证（不写 process.env） */
function collectDotEnvCredentials(dirs: readonly string[]): string[] {
  const values: string[] = [];
  const seenDirs = new Set<string>();
  for (const rawDir of dirs) {
    if (!rawDir) continue;
    const dir = resolve(rawDir);
    if (seenDirs.has(dir)) continue;
    seenDirs.add(dir);
    if (!existsSync(dir)) continue;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      // 跳过符号链接（与 walk.ts 一致）
      if (entry.isSymbolicLink() || !entry.isFile()) continue;
      if (!isProtectedDotEnvFile(entry.name)) continue;
      let raw: string;
      try {
        raw = readFileSync(join(dir, entry.name), "utf8");
      } catch {
        continue;
      }
      // 兼容常见的 `export KEY=VALUE` 写法，不污染 env.ts 原契约
      const normalized = raw.replace(/^\s*export\s+(?=[A-Za-z_][A-Za-z0-9_]*\s*=)/gm, "");
      const parsed = parseDotEnv(normalized);
      for (const [key, value] of Object.entries(parsed)) {
        const minLen = RUNTIME_API_KEY_SET.has(key)
          ? MIN_RUNTIME_CREDENTIAL_LENGTH
          : MIN_DISCOVERED_CREDENTIAL_LENGTH;
        if (isCredentialEnvName(key) && value.length >= minLen) {
          values.push(value);
        }
      }
    }
  }
  return values;
}

/** 流式文本滑动尾部缓冲脱敏器：防跨 chunk 凭证泄露到实时终端 */
export interface StreamTextRedactor {
  push(delta: string): string;
  flush(): string;
}

/**
 * 已知凭证脱敏器（只读、纯字面量替换、按长度降序）。
 * 构造后不可变；所有对象脱敏均返回全新副本，不修改调用方原对象引用。
 */
export class CredentialRedactor {
  private readonly secrets: readonly string[];
  readonly maxSecretLength: number;

  constructor(values: Iterable<string>) {
    const unique = new Set<string>();
    for (const raw of values) {
      if (typeof raw === "string" && raw.length >= MIN_RUNTIME_CREDENTIAL_LENGTH) {
        unique.add(raw);
      }
    }
    // 按长度降序排列：长值优先替换，防止短子串先切碎长凭证留下尾巴
    this.secrets = [...unique].sort((a, b) => b.length - a.length);
    this.maxSecretLength = this.secrets[0]?.length ?? 0;
  }

  get size(): number {
    return this.secrets.length;
  }

  hasSecrets(): boolean {
    return this.secrets.length > 0;
  }

  /** 对单个字符串做字面量脱敏 */
  redactText(text: string): string {
    if (this.secrets.length === 0 || text.length === 0) return text;
    let out = text;
    for (const secret of this.secrets) {
      if (out.includes(secret)) {
        out = out.split(secret).join(REDACTED_PLACEHOLDER);
      }
    }
    return out;
  }

  /** 检查单个字符串是否包含任一已知凭证（只返回布尔，不暴露原值） */
  containsKnownCredential(text: string): boolean {
    if (this.secrets.length === 0 || text.length === 0) return false;
    return this.secrets.some((secret) => text.includes(secret));
  }

  /** 递归检查任意结构化值（解析后的字符串层面，不受 JSON 转义影响）是否含已知凭证 */
  containsKnownCredentialInValue(value: unknown): boolean {
    if (this.secrets.length === 0) return false;
    const visited = new Set<object>();
    const walk = (node: unknown): boolean => {
      if (typeof node === "string") return this.containsKnownCredential(node);
      if (node === null || typeof node !== "object") return false;
      if (visited.has(node)) return false;
      visited.add(node);
      if (Array.isArray(node)) return node.some(walk);
      for (const [k, v] of Object.entries(node)) {
        if (this.containsKnownCredential(k) || walk(v)) return true;
      }
      return false;
    };
    return walk(value);
  }

  /**
   * 深度克隆并脱敏任意结构化事件数据（绝不原地修改入参引用，
   * 保证 loop 里的规则引擎与工具执行始终拿到原始 input）。
   */
  redactValue<T>(value: T): T {
    if (this.secrets.length === 0) return value;
    const seen = new WeakMap<object, unknown>();
    const walk = (node: unknown): unknown => {
      if (typeof node === "string") return this.redactText(node);
      if (node === null || typeof node !== "object") return node;
      if (seen.has(node)) return seen.get(node);
      if (node instanceof Error) {
        return this.redactText(node.message);
      }
      if (Array.isArray(node)) {
        const copy: unknown[] = [];
        seen.set(node, copy);
        for (const item of node) copy.push(walk(item));
        return copy;
      }
      const copy: Record<string, unknown> = {};
      seen.set(node, copy);
      for (const [k, v] of Object.entries(node)) {
        copy[this.redactText(k)] = walk(v);
      }
      return copy;
    };
    return walk(value) as T;
  }

  /**
   * 为流式 text-delta 创建滑动尾部缓冲器：
   * 每次仅滞留最多 maxSecretLength - 1 个字符，块结束/流结束/异常时 flush() 刷出。
   */
  createStreamRedactor(): StreamTextRedactor {
    if (this.secrets.length === 0) {
      return {
        push: (delta) => delta,
        flush: () => "",
      };
    }
    const holdBack = Math.max(0, this.maxSecretLength - 1);
    let pending = "";
    return {
      push: (delta: string): string => {
        if (delta.length === 0) return "";
        pending = this.redactText(pending + delta);
        if (pending.length <= holdBack) return "";
        const cut = pending.length - holdBack;
        const emit = pending.slice(0, cut);
        pending = pending.slice(cut);
        return emit;
      },
      flush: (): string => {
        if (pending.length === 0) return "";
        const out = this.redactText(pending);
        pending = "";
        return out;
      },
    };
  }
}

/** 空实现（测试或未启用登记表时的默认零开销兜底） */
export const NOOP_REDACTOR = new CredentialRedactor([]);

export interface CollectCredentialsOptions {
  /** 显式传入的运行时凭证（如 --api-key、生效的 apiKey） */
  explicitValues?: readonly (string | undefined)[];
  /** 进程环境变量快照（缺省不扫描） */
  env?: NodeJS.ProcessEnv;
  /** 要只读扫描受保护 .env* 文件的目录列表（如 [cwd, moInstallRoot]） */
  dirs?: readonly string[];
  /** 可能内嵌认证密码的 URL 列表（如 baseUrl） */
  urls?: readonly (string | undefined)[];
}

/** 按 ADR-0010 统一口径收集已知凭证并构建会话级 CredentialRedactor */
export function createCredentialRedactor(options: CollectCredentialsOptions): CredentialRedactor {
  const collected: string[] = [];

  for (const val of options.explicitValues ?? []) {
    if (typeof val === "string" && val.length >= MIN_RUNTIME_CREDENTIAL_LENGTH) {
      collected.push(val);
    }
  }

  if (options.env) {
    for (const [key, value] of Object.entries(options.env)) {
      if (typeof value !== "string" || value.length === 0) continue;
      const minLen = RUNTIME_API_KEY_SET.has(key)
        ? MIN_RUNTIME_CREDENTIAL_LENGTH
        : MIN_DISCOVERED_CREDENTIAL_LENGTH;
      if (isCredentialEnvName(key) && value.length >= minLen) {
        collected.push(value);
      }
    }
  }

  if (options.dirs && options.dirs.length > 0) {
    collected.push(...collectDotEnvCredentials(options.dirs));
  }

  for (const url of options.urls ?? []) {
    if (typeof url === "string" && url.length > 0) {
      collected.push(...extractUrlCredentials(url));
    }
  }

  return new CredentialRedactor(collected);
}

/**
 * 净化子进程环境变量：
 * 1. 移除所有变量名命中凭据名模式的环境变量；
 * 2. 若提供了 redactor，再按值剔除任何包含已登记已知凭证的变量。
 * 保留 PATH / HOME / TMPDIR / NVM / 代理 / SSH_AUTH_SOCK 等正常工具链变量。
 */
export function sanitizeChildEnv(
  env: NodeJS.ProcessEnv,
  redactor?: CredentialRedactor,
): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (isCredentialEnvName(key)) continue;
    if (redactor?.hasSecrets() && redactor.containsKnownCredential(value)) continue;
    clean[key] = value;
  }
  return clean;
}

export interface TraceCredentialInspection {
  /** 检查的事件总数（fork 时为切点前缀条数） */
  eventsChecked: number;
  /** 包含已知凭证的事件条数 */
  matchedEvents: number;
  /** 按事件类型聚合的命中计数（绝不含原值） */
  hitsByType: Record<string, number>;
  /** 首事件 session/start 是否缺少 credentialProtection 标记（旧版 trace） */
  unprotectedLegacy: boolean;
}

/**
 * 旧日志只读预检：复用 EventLog 的字节级容错读取，绝不截断、不改写、不创建新文件。
 * 必须在 EventLog({load:true})、forkToFile、resumeSession 与前端构造之前调用。
 */
export function inspectTraceForCredentials(
  filePath: string,
  redactor: CredentialRedactor,
  options: { upToSeq?: number } = {},
): TraceCredentialInspection {
  const { events } = readEventFileTolerant(filePath);
  const scoped =
    options.upToSeq !== undefined ? events.filter((e) => e.seq <= options.upToSeq!) : events;

  const hitsByType: Record<string, number> = {};
  let matchedEvents = 0;
  for (const event of scoped) {
    if (redactor.containsKnownCredentialInValue(event.data)) {
      matchedEvents += 1;
      hitsByType[event.type] = (hitsByType[event.type] ?? 0) + 1;
    }
  }

  const start = scoped.find((e) => e.type === "session/start");
  const startData = start?.data as SessionStartData | undefined;
  const unprotectedLegacy = start !== undefined && startData?.credentialProtection === undefined;

  return {
    eventsChecked: scoped.length,
    matchedEvents,
    hitsByType,
    unprotectedLegacy,
  };
}

/** 格式化旧日志检测提示（仅报告事件类型与数量，绝不回显凭证原值） */
export function formatTraceCredentialSummary(inspection: TraceCredentialInspection): string {
  const detail = Object.entries(inspection.hitsByType)
    .map(([type, count]) => `${type}(${count})`)
    .join(", ");
  return `共 ${inspection.matchedEvents} 条事件命中已知凭证（${detail}）`;
}
