#!/usr/bin/env python3
"""trace JSONL → 指标 JSON（M6 单一提取实现：trace→指标的解析入口只此一份——runner 提取后落 run JSON，compare 从 run JSON 消费；验证三律 3）。

用法：python3 scripts/eval-metrics.py <trace.jsonl>   → 输出一行 JSON {"metrics":{...},"session":{...}}

口径（与历史 runs 记录一致，新增指标在此钉死）：
- tokensIn/Out    各 assistant/message 的 usage 累计
- ctxPeak         单条 assistant/message 的 inputTokens+outputTokens 峰值（当时上下文规模的下近似）
- calls           tool/result 事件数
- userDecisions   permission/decision 中 source=="user" 的次数（--yes 下恒 0 属预期）
- compactions     compaction/end 事件数
- session         第一条 session/start 的 model/baseUrl/preset.name（被测口径，compare 用于一致性告警）

容错：文件缺失 / 半行 JSON（进程被杀）跳过并按 0 计——与既有 runner 的容错口径相同。
"""
import json
import sys


def extract(path: str) -> dict:
    m = {"tokensIn": 0, "tokensOut": 0, "calls": 0, "userDecisions": 0, "compactions": 0, "ctxPeak": 0, "assistantMsgs": 0}
    session = {}
    try:
        f = open(path, encoding="utf-8")
    except OSError:
        return {"metrics": m, "session": session}
    with f:
        for line in f:
            try:
                ev = json.loads(line)
            except json.JSONDecodeError:
                continue
            t = ev.get("type")
            d = ev.get("data") or {}
            if t == "assistant/message":
                u = d.get("usage") or {}
                i, o = u.get("inputTokens", 0), u.get("outputTokens", 0)
                m["tokensIn"] += i
                m["tokensOut"] += o
                m["ctxPeak"] = max(m["ctxPeak"], i + o)
                m["assistantMsgs"] += 1
            elif t == "tool/result":
                m["calls"] += 1
            elif t == "permission/decision":
                if d.get("source") == "user":
                    m["userDecisions"] += 1
            elif t == "compaction/end":
                m["compactions"] += 1
            elif t == "session/start" and not session:
                p = d.get("preset")
                session = {
                    "model": d.get("model"),
                    "baseUrl": d.get("baseUrl"),
                    "preset": p.get("name") if isinstance(p, dict) else p,
                }
    return {"metrics": m, "session": session}


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.stderr.write("用法：eval-metrics.py <trace.jsonl>\n")
        sys.exit(2)
    print(json.dumps(extract(sys.argv[1]), ensure_ascii=False))
