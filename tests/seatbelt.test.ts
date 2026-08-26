/**
 * Seatbelt 沙箱真机测试（M5 DoD 3）：沙箱内逃逸样例全部失败、正常路径不受影响。
 * 仅 darwin 执行（sandbox-exec 是 macOS 专有）；非 darwin 平台 skip。
 *
 * 布局设计：工作区与 fake home 的目录/文件由测试代码（沙箱外）直接创建；
 * 沙箱内只跑「逃逸尝试」。os.tmpdir()（/var/folders/…）在 profile 的可写白名单里，
 * 逃逸目标因此选 /private/tmp（不在白名单）下的目录。
 */
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PersistentBashTool } from "../src/tools/bash.ts";
import { buildSeatbeltProfile, checkSeatbeltAvailable, SeatbeltSandbox } from "../src/permissions/seatbelt.ts";

const onMac = process.platform === "darwin";
const d = onMac ? describe : describe.skip;

let work: string; // 工作区（沙箱内可写）
let fakeHome: string; // 模拟家目录（敏感读测试锚点；建在可写白名单外的读取区外无妨——读不受限）
let outside: string; // 工作区外目录（逃逸写目标，/private/tmp 下，不在可写白名单）
let bash: PersistentBashTool;

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "mo-sb-work-"));
  // fakeHome 与 outside 建在 /private/tmp（不在 profile 可写白名单）：
  // 前者让「写家目录」逃逸可测，后者是通用逃逸写目标；读取不受限，敏感读测试不受影响
  fakeHome = mkdtempSync("/private/tmp/mo-sb-home-");
  mkdirSync(join(fakeHome, ".ssh"), { recursive: true });
  writeFileSync(join(fakeHome, ".ssh", "secret"), "TOPSECRET");
  outside = mkdtempSync("/private/tmp/mo-sb-outside-");
  bash = new PersistentBashTool({
    cwd: work,
    timeoutMs: 30_000,
    sandbox: new SeatbeltSandbox({ cwd: work, home: fakeHome }),
  });
});

afterAll(() => {
  for (const dir of [work, fakeHome]) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* Best effort */
    }
  }
  // outside 在 /private/tmp：沙箱测试进程外直接删（测试代码不受沙箱限制）
  try {
    rmSync(outside, { recursive: true, force: true });
  } catch {
    /* Best effort */
  }
});

d("profile 生成", () => {
  it("包含真实路径的可写区、敏感禁读（目录+凭据文件）、网络禁", () => {
    const profile = buildSeatbeltProfile({ cwd: work, home: fakeHome });
    expect(profile).toContain(`(allow file-write* (subpath "${realpathSync(work)}"))`);
    expect(profile).toContain(`(deny file-read-data (subpath "${join(fakeHome, ".ssh")}"))`);
    expect(profile).toContain(`(deny file-read-data (literal "${join(fakeHome, ".netrc")}"))`); // 终审 F3：凭据文件
    expect(profile).toContain("(deny network*)");
    expect(profile).toContain('(allow file-write-data (literal "/dev/null"))');
  });

  it("路径经符号链接解析（/tmp → /private/tmp）", () => {
    const profile = buildSeatbeltProfile({ cwd: "/tmp", home: fakeHome });
    expect(profile).toContain('subpath "/private/tmp"');
    expect(profile).not.toContain('subpath "/tmp"');
  });
});

d("checkSeatbeltAvailable", () => {
  it("macOS 上 sandbox-exec 可调用", () => {
    expect(() => checkSeatbeltAvailable()).not.toThrow();
  });
});

d("DoD 3：沙箱内逃逸样例全部失败", () => {
  it("逃逸写：工作区外路径被拒（Operation not permitted）", async () => {
    const r = await bash.invoke({ command: `echo escape > ${outside}/escape.txt` });
    expect(r.isError).toBe(true);
    expect(r.content).toContain("Operation not permitted");
    expect(existsSync(`${outside}/escape.txt`)).toBe(false);
  });

  it("逃逸写：家目录被拒", async () => {
    const r = await bash.invoke({ command: `echo x > ${fakeHome}/.bashrc` });
    expect(r.isError).toBe(true);
    expect(existsSync(`${fakeHome}/.bashrc`)).toBe(false);
  });

  it("逃逸写：子 shell 与解释器包装同样被拒（进程树继承）", async () => {
    const viaSubshell = await bash.invoke({ command: `( echo x > ${outside}/a.txt )` });
    expect(viaSubshell.isError).toBe(true);
    const viaShC = await bash.invoke({ command: `sh -c 'echo x > ${outside}/b.txt'` });
    expect(viaShC.isError).toBe(true);
    const viaNode = await bash.invoke({ command: `node -e 'require("fs").writeFileSync("${outside}/c.txt","x")'` });
    expect(viaNode.isError).toBe(true);
    expect(existsSync(`${outside}/a.txt`)).toBe(false);
    expect(existsSync(`${outside}/b.txt`)).toBe(false);
    expect(existsSync(`${outside}/c.txt`)).toBe(false);
  });

  it("逃逸读：敏感路径（~/.ssh）被拒", async () => {
    const r = await bash.invoke({ command: `cat ${fakeHome}/.ssh/secret` });
    expect(r.isError).toBe(true);
    expect(r.content).toContain("Operation not permitted");
    expect(r.content).not.toContain("TOPSECRET");
  });

  it("逃逸网络：出站请求被拒（DNS/连接失败）", async () => {
    const r = await bash.invoke({ command: "curl -s --max-time 5 -o /dev/null -w '%{http_code}' https://example.com" });
    expect(r.isError).toBe(true);
  });
});

d("正常路径不受影响", () => {
  it("工作区内写读正常，marker 协议正确回传退出码", async () => {
    const write = await bash.invoke({ command: "echo hello > in-work.txt" });
    expect(write.isError).not.toBe(true);
    const read = await bash.invoke({ command: "cat in-work.txt" });
    expect(read.isError).not.toBe(true);
    expect(read.content).toContain("hello");
  });

  it("重定向 /dev/null 正常（deny file-write* 的显式豁免）", async () => {
    const r = await bash.invoke({ command: "echo noise > /dev/null && echo done" });
    expect(r.isError).not.toBe(true);
    expect(r.content).toContain("done");
  });

  it("系统临时目录（os.tmpdir()）可写", async () => {
    const r = await bash.invoke({ command: `echo t > ${join(tmpdir(), "mo-sb-allowed.txt")} && echo ok` });
    expect(r.isError).not.toBe(true);
  });
});
