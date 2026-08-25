/**
 * 示例插件（M4 DoD 2）：http_get——给 mo 一个「查网页/文档」的工具。
 *
 * 第三方视角的要点：
 * - 放在核心目录之外（examples/plugins/），加载它不需要修改 src/ 下任何文件：
 *   `mo --plugin examples/plugins/http_get.ts`（或写进 preset 配置的 plugins 字段）。
 * - 形状只有契约：`export default { name, tools: [工厂...] }`。类型导入
 *   （satisfies / ToolContext）只是本仓库内的 DX——真正的契约是运行时结构
 *   校验（preset/assemble.ts），第三方插件可以零依赖 mo 的任何类型。
 * - 工厂在装配期被调用一次，拿到的 ctx 是装配期依赖快照（cwd / provider /
 *   gate 等）；invoke 的运行时上下文（signal）由 loop 注入。
 * - 本示例复用了核心的 truncateMiddle（同仓库所以直接 import）——第三方
 *   自带实现时自行负责输出上限；loop 的 32k 兜底截断对所有工具生效。
 */
import { truncateMiddle } from "../../src/tools/truncate.ts";
import type { ToolContext } from "../../src/preset/types.ts";
import type { MoPlugin } from "../../src/preset/types.ts";

const MAX_CHARS = 16_000;
const TIMEOUT_MS = 15_000;

export default {
  name: "http_get",
  tools: [
    (ctx: ToolContext) => ({
      name: "http_get",
      description:
        "Fetch an HTTP(S) URL and return the response body as text. Use it to consult web " +
        "documentation or public APIs when the local repository does not answer the question. " +
        "Prefer targeted URLs (a specific doc page, an API endpoint with precise query " +
        "parameters) — the body is truncated to 16k characters, so broad pages lose their " +
        "tail. Non-2xx responses, timeouts (15s) and non-http(s) schemes return an error " +
        "output that includes the status code; fix the URL instead of retrying blindly.",
      parameters: {
        type: "object",
        properties: {
          url: {
            type: "string",
            description: "Absolute http(s) URL to fetch (query string included)",
          },
        },
        required: ["url"],
        additionalProperties: false,
      },
      async invoke(input: Record<string, unknown>, toolCtx?: { signal?: AbortSignal }) {
        // ctx（装配期）在这个工具里用不上，但签名保持一致——见文件头注释
        void ctx;
        const url = typeof input.url === "string" ? input.url.trim() : "";
        if (url.length === 0) {
          return { content: "http_get: input.url is required.", isError: true };
        }
        let parsed: URL;
        try {
          parsed = new URL(url);
        } catch {
          return { content: `http_get: not a valid absolute URL: ${JSON.stringify(url)}.`, isError: true };
        }
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          return { content: `http_get: only http(s) URLs are supported (got ${parsed.protocol}).`, isError: true };
        }
        const signal = AbortSignal.any(
          [AbortSignal.timeout(TIMEOUT_MS), ...(toolCtx?.signal ? [toolCtx.signal] : [])],
        );
        let res: Response;
        try {
          res = await fetch(url, { signal, redirect: "follow", headers: { accept: "text/plain, text/markdown, application/json;q=0.8, */*;q=0.5" } });
        } catch (err) {
          return {
            content: `http_get: request failed: ${err instanceof Error ? err.message : String(err)} (timeout is ${TIMEOUT_MS}ms)`,
            isError: true,
          };
        }
        const body = await res.text();
        if (!res.ok) {
          // 状态行必须在最前：截断 banner 只在超长时出现，状态码不能依赖它
          return {
            content: `http_get: HTTP ${res.status} ${res.statusText}\n` + truncateMiddle(body, MAX_CHARS, "error body", "Fix the URL or request instead of retrying."),
            isError: true,
          };
        }
        return { content: truncateMiddle(body, MAX_CHARS, "response body", "Fetch a more specific URL or an endpoint that returns only the relevant part.") };
      },
    }),
  ],
} satisfies MoPlugin;
