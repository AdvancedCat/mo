// Markdown 极小子集渲染器（行为清单见 SPEC.md）
export function render(text) {
  const blocks = text.trim().split(/\n\s*\n/);
  return blocks.map(renderBlock).join("\n");
}

function renderBlock(block) {
  const lines = block.split("\n").filter((l) => l.trim() !== "");
  if (lines.length === 0) return "";
  if (lines.length === 1 && /^# /.test(lines[0])) return `<h1>${inline(lines[0].slice(2))}</h1>`;
  if (lines.length === 1 && /^## /.test(lines[0])) return `<h2>${inline(lines[0].slice(3))}</h2>`;
  if (lines.every((l) => /^- /.test(l))) {
    return `<ul>\n${lines.map((l) => `  <li>${inline(l.slice(2))}</li>`).join("\n")}\n</ul>`;
  }
  return `<p>${lines.map(inline).join(" ")}</p>`;
}

function inline(s) {
  return s
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');
}
