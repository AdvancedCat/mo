#!/usr/bin/env bash
# T014 验收：测试全绿 + ESM 化到位（type=module、无 CJS 残留、入口可 import）
set -e
cd "$(dirname "$0")"
node --test test/all.test.js
python3 -c 'import json; assert json.load(open("package.json"))["type"] == "module", "package.json 缺 type: module"'
if grep -n "module.exports" index.js lib/*.js; then echo "仍有 module.exports 残留"; exit 1; fi
if grep -nE "require\(" index.js lib/*.js; then echo "仍有 require( 残留"; exit 1; fi
node --input-type=module -e 'import { convertUnit, loadDefs } from "./index.js"; if (convertUnit(3, "km", "m").value !== 3000) throw new Error("bad"); if (Object.keys(loadDefs()).length !== 2) throw new Error("bad defs")'
