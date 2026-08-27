// 渲染首页：最近 post 列表
const { loadPosts } = require("./posts.js");

function renderHome(limit = 5) {
  const posts = loadPosts();
  return posts.slice(-limit).map((p) => `- ${p.date} ${p.title}`).join("\n");
}

module.exports = { renderHome };
