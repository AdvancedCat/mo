/** 前端驱动器：stdin、输入循环与终端生命周期的唯一拥有者（ADR-0009）。 */
export interface Frontend<TStartup = void> {
  /** 启动并驱动一个入口，返回进程退出码（0 视为省略） */
  run(startup: TStartup): Promise<number | undefined>;
}
