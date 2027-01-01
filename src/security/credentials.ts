/**
 * 已知凭证保护单一实现（ADR-0010，遵循验证三律 3「同一语义只有一个实现」）。
 *
 * 职责收敛为四块：
 * 1. 受保护项目文件判定（isProtectedProjectFile）：供 walk 隐式跳过与 policy 显式读降 ask 共用；
 * 2. 已知凭证登记表与脱敏（CredentialRedactor）：
 *    - 事件协议感知脱敏（redactEventData / eventDataContainsKnownCredential），保护固定 schema 键与枚举不被误改；
 *    - 动态载荷深拷贝脱敏（含字符串、动态键与数值标量凭证），绝不修改调用方原对象引用；
 *    - 多行凭证保留行号脱敏（redactMultilinePreservingLines），供 grep/view 拆行前使用；
 *    - 流式最长匹配 + UTF-16 代理对安全尾部缓冲脱敏器（createStreamRedactor）；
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

/**
 * 命中凭据语义的环境变量名模式：
 * 覆盖带下划线（MY_API_KEY）、无下划线拼接（PGPASSWORD / DBPASSWORD）及驼峰（GitHubToken / MyApiKey）形态。
 */
const CREDENTIAL_ENV_NAME_RE =
  /(?:API_?KEY|AUTH_?TOKEN|ACCESS_?TOKEN|REFRESH_?TOKEN|SECRET_?KEY|PRIVATE_?KEY|CLIENT_?SECRET|ACCESS_?KEY_?ID|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|CREDENTIALS)(?:$|_|\d)/i;

/** 命令行参数中形如 `--api-key=xxx` 的敏感赋值模式 */
const SENSITIVE_ARG_ASSIGNMENT_RE =
  /(--?[a-z0-9_-]*(?:key|token|secret|password|passwd|credential|auth)[a-z0-9_-]*)=([^\s）)]+)/gi;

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

/** 单个命令行参数报错脱敏：防 `--api-key=secret` 形态回显 */
export function redactArgToken(arg: string): string {
  return arg.replace(
    /^(--?[a-z0-9_-]*(?:key|token|secret|password|passwd|credential|auth)[a-z0-9_-]*)=.+$/i,
    `$1=${REDACTED_PLACEHOLDER}`,
  );
}

/** 整段参数诊断文案脱敏：兜底 `needValue` 等把敏感参数嵌入中文错误消息的场景 */
export function redactEmbeddedArgTokens(text: string): string {
  return text.replace(SENSITIVE_ARG_ASSIGNMENT_RE, `$1=${REDACTED_PLACEHOLDER}`);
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

/** 将多行凭证替换为保留原换行符与行数的占位文本，且不为末尾空段额外生成占位符，确保 grep / view 行号与下一行不漂移 */
function multilinePlaceholderFor(secret: string): string {
  if (!secret.includes("\n") && !secret.includes("\r")) return REDACTED_PLACEHOLDER;
  return secret.replace(/[^\r\n]+/g, REDACTED_PLACEHOLDER);
}

/** 判断 UTF-16 code unit 是否为高代理项（避免在代理对中间切分导致 emoji 乱码） */
function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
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

  /** 对单个字符串做字面量脱敏（最长匹配优先） */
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

  /**
   * 对原始文件内容做脱敏并保留多行凭证的行数（供 grep / editor view 在拆行与插行号前调用），
   * 避免多行私钥/PEM 被拆行后失去匹配，同时保证普通源码的行号不偏移。
   */
  redactMultilinePreservingLines(text: string): string {
    if (this.secrets.length === 0 || text.length === 0) return text;
    let out = text;
    for (const secret of this.secrets) {
      if (out.includes(secret)) {
        out = out.split(secret).join(multilinePlaceholderFor(secret));
      }
    }
    return out;
  }

  /** 检查单个字符串是否包含任一已知凭证（只返回布尔，不暴露原值） */
  containsKnownCredential(text: string): boolean {
    if (this.secrets.length === 0 || text.length === 0) return false;
    return this.secrets.some((secret) => text.includes(secret));
  }

  /** 检查动态载荷（如 tool_use.input / tool/started.input）中是否含已知凭证（含字符串、动态键与数值标量） */
  containsKnownCredentialInDynamicPayload(value: unknown): boolean {
    if (this.secrets.length === 0) return false;
    const visited = new Set<object>();
    const walk = (node: unknown): boolean => {
      if (typeof node === "string") return this.containsKnownCredential(node);
      if (typeof node === "number") return this.containsKnownCredential(String(node));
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
   * 深度克隆并脱敏动态参数载荷（tool_use.input / tool/started.input 等自由对象）：
   * 脱敏字符串、动态对象键以及序列化后命中已知凭证的数值标量；绝不原地修改入参引用。
   */
  redactValue<T>(value: T): T {
    if (this.secrets.length === 0) return value;
    const seen = new WeakMap<object, unknown>();
    const walk = (node: unknown): unknown => {
      if (typeof node === "string") return this.redactText(node);
      if (typeof node === "number") {
        return this.containsKnownCredential(String(node)) ? REDACTED_PLACEHOLDER : node;
      }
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
   * 事件协议感知脱敏（ADR-0010）：
   * 严格保留所有固定 schema 键、消息角色（user/assistant）、内容块类型（text/tool_use/tool_result）、
   * 结束原因枚举、调用 ID 与统计字段，仅对自由文本与动态工具参数载荷做脱敏，防止短凭证破坏事件结构。
   */
  redactEventData(type: string, data: unknown): unknown {
    if (this.secrets.length === 0 || data === null || typeof data !== "object") {
      return typeof data === "string" ? this.redactText(data) : data;
    }
    const d = data as Record<string, unknown>;
    switch (type) {
      case "session/start":
        return {
          ...d,
          ...(typeof d.model === "string" ? { model: this.redactText(d.model) } : {}),
          ...(typeof d.cwd === "string" ? { cwd: this.redactText(d.cwd) } : {}),
          ...(typeof d.systemPrompt === "string" ? { systemPrompt: this.redactText(d.systemPrompt) } : {}),
          ...(typeof d.baseUrl === "string" ? { baseUrl: this.redactText(d.baseUrl) } : {}),
        };
      case "user/message":
      case "assistant/message":
        return {
          ...d,
          ...(d.message !== null && typeof d.message === "object"
            ? { message: this.redactMessage(d.message as Record<string, unknown>) }
            : {}),
        };
      case "assistant/chunk":
        if (d.type === "text-delta" && typeof d.text === "string") {
          return { ...d, text: this.redactText(d.text) };
        }
        if (d.type === "tool-call-delta" && typeof d.argumentsDelta === "string") {
          return { ...d, argumentsDelta: this.redactText(d.argumentsDelta) };
        }
        return { ...d };
      case "context/inject":
        return { ...d, ...(typeof d.text === "string" ? { text: this.redactText(d.text) } : {}) };
      case "tool/started":
        return { ...d, ...(d.input !== undefined ? { input: this.redactValue(d.input) } : {}) };
      case "tool/result":
        return { ...d, ...(typeof d.content === "string" ? { content: this.redactText(d.content) } : {}) };
      case "permission/request":
        return { ...d, ...(typeof d.inputPreview === "string" ? { inputPreview: this.redactText(d.inputPreview) } : {}) };
      case "permission/decision":
        return { ...d, ...(typeof d.reason === "string" ? { reason: this.redactText(d.reason) } : {}) };
      case "compaction/end":
        return { ...d, ...(typeof d.summary === "string" ? { summary: this.redactText(d.summary) } : {}) };
      case "subagent/started":
        return {
          ...d,
          ...(typeof d.prompt === "string" ? { prompt: this.redactText(d.prompt) } : {}),
          ...(typeof d.subTracePath === "string" ? { subTracePath: this.redactText(d.subTracePath) } : {}),
          ...(typeof d.model === "string" ? { model: this.redactText(d.model) } : {}),
        };
      case "subagent/end":
        // 兼容旧版 subagent/end 可能残留的未截断 text 字段，保留统计字段豁免
        return {
          ...d,
          ...(typeof d.text === "string" ? { text: this.redactText(d.text) } : {}),
        };
      case "agent/error":
        return { ...d, ...(typeof d.message === "string" ? { message: this.redactText(d.message) } : {}) };
      case "turn/start":
      case "turn/end":
      case "session/resume":
      case "session/fork":
      case "state/reset":
      case "compaction/start":
        return { ...d };
      default:
        // 未知扩展事件：仅脱敏字符串值与数值载荷，保留对象键不破坏未知 schema
        return this.redactPreservingKeys(d);
    }
  }

  /** 与 redactEventData 严格同口径的事件载荷凭证检测（供旧日志只读预检使用） */
  containsKnownCredentialInEventData(type: string, data: unknown): boolean {
    if (this.secrets.length === 0 || data === null || data === undefined) return false;
    if (typeof data === "string") return this.containsKnownCredential(data);
    if (typeof data !== "object") return false;
    const d = data as Record<string, unknown>;
    switch (type) {
      case "session/start":
        return (
          (typeof d.model === "string" && this.containsKnownCredential(d.model)) ||
          (typeof d.cwd === "string" && this.containsKnownCredential(d.cwd)) ||
          (typeof d.systemPrompt === "string" && this.containsKnownCredential(d.systemPrompt)) ||
          (typeof d.baseUrl === "string" && this.containsKnownCredential(d.baseUrl))
        );
      case "user/message":
      case "assistant/message":
        return d.message !== null && typeof d.message === "object"
          ? this.messageContainsKnownCredential(d.message as Record<string, unknown>)
          : false;
      case "assistant/chunk":
        return (
          (d.type === "text-delta" && typeof d.text === "string" && this.containsKnownCredential(d.text)) ||
          (d.type === "tool-call-delta" && typeof d.argumentsDelta === "string" && this.containsKnownCredential(d.argumentsDelta))
        );
      case "context/inject":
        return typeof d.text === "string" && this.containsKnownCredential(d.text);
      case "tool/started":
        return this.containsKnownCredentialInDynamicPayload(d.input);
      case "tool/result":
        return typeof d.content === "string" && this.containsKnownCredential(d.content);
      case "permission/request":
        return typeof d.inputPreview === "string" && this.containsKnownCredential(d.inputPreview);
      case "permission/decision":
        return typeof d.reason === "string" && this.containsKnownCredential(d.reason);
      case "compaction/end":
        return typeof d.summary === "string" && this.containsKnownCredential(d.summary);
      case "subagent/started":
        return (
          (typeof d.prompt === "string" && this.containsKnownCredential(d.prompt)) ||
          (typeof d.subTracePath === "string" && this.containsKnownCredential(d.subTracePath)) ||
          (typeof d.model === "string" && this.containsKnownCredential(d.model))
        );
      case "subagent/end":
        // 兼容旧日志 subagent/end 历史残留的 text 字段
        return typeof d.text === "string" && this.containsKnownCredential(d.text);
      case "agent/error":
        return typeof d.message === "string" && this.containsKnownCredential(d.message);
      case "turn/start":
      case "turn/end":
      case "session/resume":
      case "session/fork":
      case "state/reset":
      case "compaction/start":
        return false;
      default:
        return this.preservingKeysContainsKnownCredential(d);
    }
  }

  private redactMessage(msg: Record<string, unknown>): Record<string, unknown> {
    const content = msg.content;
    if (typeof content === "string") {
      return { ...msg, content: this.redactText(content) };
    }
    if (!Array.isArray(content)) return { ...msg };
    return {
      ...msg,
      content: content.map((block) => {
        if (block === null || typeof block !== "object") return block;
        const b = block as Record<string, unknown>;
        if (b.type === "text" && typeof b.text === "string") {
          return { ...b, text: this.redactText(b.text) };
        }
        if (b.type === "tool_use") {
          return {
            ...b,
            ...(b.input !== undefined ? { input: this.redactValue(b.input) } : {}),
            ...(typeof b.inputError === "string" ? { inputError: this.redactText(b.inputError) } : {}),
          };
        }
        if (b.type === "tool_result" && typeof b.content === "string") {
          return { ...b, content: this.redactText(b.content) };
        }
        return { ...b };
      }),
    };
  }

  private messageContainsKnownCredential(msg: Record<string, unknown>): boolean {
    const content = msg.content;
    if (typeof content === "string") return this.containsKnownCredential(content);
    if (!Array.isArray(content)) return false;
    return content.some((block) => {
      if (block === null || typeof block !== "object") return false;
      const b = block as Record<string, unknown>;
      if (b.type === "text" && typeof b.text === "string") return this.containsKnownCredential(b.text);
      if (b.type === "tool_use") {
        return (
          this.containsKnownCredentialInDynamicPayload(b.input) ||
          (typeof b.inputError === "string" && this.containsKnownCredential(b.inputError))
        );
      }
      if (b.type === "tool_result" && typeof b.content === "string") return this.containsKnownCredential(b.content);
      return false;
    });
  }

  private redactPreservingKeys(value: unknown): unknown {
    const seen = new WeakMap<object, unknown>();
    const walk = (node: unknown): unknown => {
      if (typeof node === "string") return this.redactText(node);
      if (typeof node === "number") return this.containsKnownCredential(String(node)) ? REDACTED_PLACEHOLDER : node;
      if (node === null || typeof node !== "object") return node;
      if (seen.has(node)) return seen.get(node);
      if (Array.isArray(node)) {
        const copy: unknown[] = [];
        seen.set(node, copy);
        for (const item of node) copy.push(walk(item));
        return copy;
      }
      const copy: Record<string, unknown> = {};
      seen.set(node, copy);
      for (const [k, v] of Object.entries(node)) copy[k] = walk(v);
      return copy;
    };
    return walk(value);
  }

  private preservingKeysContainsKnownCredential(value: unknown): boolean {
    const visited = new Set<object>();
    const walk = (node: unknown): boolean => {
      if (typeof node === "string") return this.containsKnownCredential(node);
      if (typeof node === "number") return this.containsKnownCredential(String(node));
      if (node === null || typeof node !== "object") return false;
      if (visited.has(node)) return false;
      visited.add(node);
      if (Array.isArray(node)) return node.some(walk);
      return Object.values(node).some(walk);
    };
    return walk(value);
  }

  /**
   * 为流式 text-delta 创建滑动尾部缓冲器：
   * 1. 不在未定尾部提前替换短凭证（解决共享前缀的长凭证被截断泄露尾巴）；
   * 2. 仅在确认无更长凭证可能从当前位置继续匹配时，按最长匹配优先替换；
   * 3. 切分安全前缀时避开 UTF-16 高低代理对，不破坏 emoji 等非 BMP 字符。
   */
  createStreamRedactor(): StreamTextRedactor {
    if (this.secrets.length === 0) {
      return {
        push: (delta) => delta,
        flush: () => "",
      };
    }
    const holdBack = Math.max(0, this.maxSecretLength - 1);
    const secrets = this.secrets;
    let pending = "";

    /**
     * 在当前 pending 中按「最早出现位置优先、同起点最长匹配优先」推进脱敏；
     * final=false 时，若某起点仍可能是更长凭证的前缀则停止等待后续 chunk。
     */
    const drain = (final: boolean): string => {
      let emitted = "";
      for (;;) {
        if (pending.length === 0) break;

        // 找最早出现的完整匹配位置
        let earliestIdx = -1;
        let longestMatchLen = 0;
        for (const secret of secrets) {
          const idx = pending.indexOf(secret);
          if (idx === -1) continue;
          if (earliestIdx === -1 || idx < earliestIdx || (idx === earliestIdx && secret.length > longestMatchLen)) {
            earliestIdx = idx;
            longestMatchLen = secret.length;
          }
        }

        if (earliestIdx !== -1) {
          // 将与 [earliestIdx, mergeEnd) 重叠的所有完整匹配区间归并，防止短匹配切碎不同起点的重叠长凭证
          let mergeEnd = earliestIdx + longestMatchLen;
          let expanded = true;
          while (expanded) {
            expanded = false;
            for (const secret of secrets) {
              let searchFrom = earliestIdx;
              while (searchFrom < mergeEnd) {
                const idx = pending.indexOf(secret, searchFrom);
                if (idx === -1 || idx >= mergeEnd) break;
                if (idx + secret.length > mergeEnd) {
                  mergeEnd = idx + secret.length;
                  expanded = true;
                }
                searchFrom = idx + 1;
              }
            }
          }

          // 非 flush 阶段：若存在任何 pos < mergeEnd 使 pending.slice(pos) 是某条已知凭证的严格前缀
          // （覆盖同起点共享前缀、短凭证居中、以及跨起点部分重叠如 `token=demo` + `demo-xxxx`），
          // 必须等待后续 chunk 确定完整重叠区间，不能提前切碎输出
          if (!final) {
            let blockerPos = -1;
            const scanStart = Math.max(0, pending.length - this.maxSecretLength + 1);
            const scanEnd = Math.min(mergeEnd, pending.length);
            for (let pos = scanStart; pos < scanEnd; pos++) {
              const tail = pending.slice(pos);
              if (secrets.some((secret) => secret.length > tail.length && secret.startsWith(tail))) {
                blockerPos = pos;
                break;
              }
            }
            if (blockerPos !== -1) {
              let safeEnd = Math.min(earliestIdx, blockerPos, Math.max(0, pending.length - holdBack));
              if (safeEnd > 0 && isHighSurrogate(pending.charCodeAt(safeEnd - 1))) safeEnd -= 1;
              if (safeEnd > 0) {
                emitted += pending.slice(0, safeEnd);
                pending = pending.slice(safeEnd);
              }
              break;
            }
          }
          // 重叠区间已确定：整体替换为占位符
          emitted += pending.slice(0, earliestIdx) + REDACTED_PLACEHOLDER;
          pending = pending.slice(mergeEnd);
          continue;
        }

        // pending 中暂无任何完整匹配
        if (final) {
          emitted += pending;
          pending = "";
          break;
        }
        let safeEnd = pending.length - holdBack;
        if (safeEnd > 0 && isHighSurrogate(pending.charCodeAt(safeEnd - 1))) safeEnd -= 1;
        if (safeEnd > 0) {
          emitted += pending.slice(0, safeEnd);
          pending = pending.slice(safeEnd);
        }
        break;
      }
      return emitted;
    };

    return {
      push: (delta: string): string => {
        if (delta.length === 0) return "";
        pending += delta;
        return drain(false);
      },
      flush: (): string => drain(true),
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
    if (redactor.containsKnownCredentialInEventData(event.type, event.data)) {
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
