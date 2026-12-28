"use strict";

/* Which open positions have moved together, from observed prices. */
(function exposeCorrelation(root) {
  const BUCKET_SECONDS = 6 * 3600;
  const MIN_CHANGES = 60;
  const TOGETHER = 0.3;

  /* Last price of each six-hour block, as log-odds. */
  function blocks(points) {
    const series = new Map();
    for (const [seconds, price] of points) {
      if (price > 0 && price < 1) series.set(Math.floor(seconds / BUCKET_SECONDS), Math.log(price / (1 - price)));
    }
    return series;
  }

  /* Pearson correlation with its approximate 95 % interval (Fisher). */
  function correlate(left, right) {
    const n = left.length;
    const mean = values => values.reduce((sum, value) => sum + value, 0) / n;
    const [leftMean, rightMean] = [mean(left), mean(right)];
    let covariance = 0;
    let leftSquares = 0;
    let rightSquares = 0;
    for (let index = 0; index < n; index += 1) {
      const [a, b] = [left[index] - leftMean, right[index] - rightMean];
      covariance += a * b;
      leftSquares += a * a;
      rightSquares += b * b;
    }
    if (leftSquares / n < 1e-16 || rightSquares / n < 1e-16) return null;
    const value = Math.min(1, Math.max(-1, covariance / Math.sqrt(leftSquares * rightSquares)));
    const margin = 1.96 / Math.sqrt(n - 3);
    return { value, low: Math.tanh(Math.atanh(value) - margin), high: Math.tanh(Math.atanh(value) + margin), changes: n };
  }

  function pair(left, right) {
    const [a, b] = [blocks(left), blocks(right)];
    const shared = [...a.keys()].filter(block => b.has(block)).sort((x, y) => x - y);
    if (shared.length <= MIN_CHANGES) return null;
    const changes = series => shared.slice(1).map((block, index) => series.get(block) - series.get(shared[index]));
    return correlate(changes(a), changes(b));
  }

  /*
   * Pairs of positions of different events, and the groups that behave like a
   * single bet: only pairs whose whole interval is above TOGETHER join them.
   */
  function analyse(positions, histories, equity) {
    const pairs = [];
    const group = positions.map((_, index) => index);
    for (let i = 0; i < positions.length; i += 1) {
      for (let j = i + 1; j < positions.length; j += 1) {
        const sameEvent = positions[i].eventId === positions[j].eventId;
        const [left, right] = [histories[positions[i].tokenId], histories[positions[j].tokenId]];
        const result = sameEvent || !left || !right ? null : pair(left, right);
        if (!sameEvent) pairs.push({ positions: [positions[i], positions[j]], result });
        if (sameEvent || result?.low >= TOGETHER) {
          const [from, to] = [group[j], group[i]];
          group.forEach((value, index) => { if (value === from) group[index] = to; });
        }
      }
    }
    const groups = [...new Set(group)].map(id => positions.filter((_, index) => group[index] === id))
      .filter(members => new Set(members.map(item => item.eventId)).size > 1)
      .map(members => ({ positions: members, share: members.reduce((sum, item) => sum + item.cost, 0) / equity }));
    return { pairs, groups };
  }

  const correlation = { TOGETHER, pair, analyse };
  if (typeof module !== "undefined" && module.exports) module.exports = correlation;
  root.PeleCorrelation = correlation;
})(globalThis);
