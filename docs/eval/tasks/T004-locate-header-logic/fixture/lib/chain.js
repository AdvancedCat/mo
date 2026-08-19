// 中间件组合器
function compose(middlewares) {
  return function pipeline(req, handler) {
    let index = -1;
    function dispatch(i) {
      if (i <= index) throw new Error("next() called twice");
      index = i;
      const mw = middlewares[i];
      if (!mw) return handler(req);
      return mw(req, () => dispatch(i + 1));
    }
    return dispatch(0);
  };
}

module.exports = { compose };
