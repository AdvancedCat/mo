// posts 读取与解析：每次都读磁盘
const fs = require("node:fs");

function loadPosts() {
  const raw = fs.readFileSync(process.env.POSTS_FILE || "./posts.json", "utf8");
  const posts = JSON.parse(raw);
  return [...posts].sort((a, b) => a.date.localeCompare(b.date));
}

module.exports = { loadPosts };
