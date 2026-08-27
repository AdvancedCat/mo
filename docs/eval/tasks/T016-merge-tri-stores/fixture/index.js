// 工厂：按场景暴露三个 store
module.exports = {
  fileStore: require("./lib/file-store.js"),
  memoryStore: require("./lib/memory-store.js"),
  localStore: require("./lib/local-store.js"),
};
