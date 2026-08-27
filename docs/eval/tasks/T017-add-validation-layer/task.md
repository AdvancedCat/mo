src/api.js 的三个入口目前对输入照单全收（任何垃圾都会进入订单库）。请加一层输入校验：

1. 新建 src/validation.js：导出 `ValidationError`（含 `field` 与 `reason` 属性）与 `validate(schema, input)`。schema 形如 `{ quantity: { type: "int", required: true, min: 1, max: 999 }, status: { type: "string", enum: [...] } }`，支持的规则：`type`（"string" | "int"）、`required`（缺省 false；required 时 null/undefined/空字符串都非法）、`min`/`max`（数值边界）、`maxLength`（字符串长度）、`enum`（枚举值）。违规即抛 ValidationError（field=字段名，reason=简短英文原因，如 "required" / "expected int" / "too large"）；
2. 三个 API 入口接入校验：createOrder（sku 必填非空 string；quantity 必填 int 1..999；note 可选 string ≤200 字符）、updateStatus（status 只允许 created/paid/shipped/done 四值）、getOrder（id 非空 string）；
3. 合法输入的行为完全不变（test/all.test.js 是快照）。

新行为的验收测试在 test/validation.test.js（当前是红的），实现到全绿。不要修改 test/ 目录下的任何文件。
