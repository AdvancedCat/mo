// 文件存储：回调风格（save/load 均为 (…, cb)），JSON 落盘
const fs = require("node:fs");
const path = require("node:path");

function dir() {
  return process.env.FILE_STORE_DIR || "./store-data";
}

function save(key, value, cb) {
  const file = path.join(dir(), `${key}.json`);
  fs.mkdir(dir(), { recursive: true }, (err) => {
    if (err) return cb(err);
    fs.writeFile(file, JSON.stringify(value), cb);
  });
}

function load(key, cb) {
  fs.readFile(path.join(dir(), `${key}.json`), "utf8", (err, raw) => {
    if (err) return cb(err);
    try {
      cb(null, JSON.parse(raw));
    } catch (e) {
      cb(e);
    }
  });
}

module.exports = { save, load };
