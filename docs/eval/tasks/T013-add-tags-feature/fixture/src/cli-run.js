#!/usr/bin/env node
// CLI 入口：单命令执行后打印结果
const { run } = require("./cli.js");
console.log(run(process.argv.slice(2)));
