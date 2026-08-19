// 随机数小工具
const crypto = require("node:crypto");

function randomHex(bytes) {
  return crypto.randomBytes(bytes).toString("hex");
}

module.exports = { randomHex };
