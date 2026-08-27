# stats 模块规格

实现 `lib/stats.js`，全部为纯函数（不改输入、不 IO）。非法输入统一抛 `RangeError`。

数值统一保留 4 位小数（round-half-away-from-zero）。

## mean(nums)

- 算术平均数。
- 空数组抛 `RangeError("empty")`。

## median(nums)

- 中位数：排序后奇数个取正中元素；偶数个取中间两数的平均（保留 4 位小数）。
- 排序不得修改传入数组。
- 空数组抛 `RangeError("empty")`。

## movingAverage(nums, window)

- 返回与 nums 等长的数组：前 `window - 1` 个位置为 `null`；其后第 `i` 位（0 起）等于 `nums[i - window + 1 .. i]` 共 window 个数的 mean（同一舍入口径）。
- `window < 1` 或 `window > nums.length` 抛 `RangeError("bad window")`。

## percentile(nums, p)

- `p` 为 0–100 的百分位数；最近邻取值：将 nums 升序排序后，取下标 `ceil(p / 100 * n) - 1` 的元素（下标负则取 0）。
- `nums` 为空、`p` 不在 [0, 100] 内抛 `RangeError`。
- 排序不得修改传入数组。
