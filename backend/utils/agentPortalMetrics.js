const counters = new Map();
const timings = new Map();

function increment(name, labels = {}) {
  const key = `${name}:${JSON.stringify(labels)}`;
  counters.set(key, (counters.get(key) || 0) + 1);
}

function observe(name, milliseconds, labels = {}) {
  const key = `${name}:${JSON.stringify(labels)}`;
  const current = timings.get(key) || { count: 0, totalMs: 0, maxMs: 0 };
  current.count += 1;
  current.totalMs += Number(milliseconds) || 0;
  current.maxMs = Math.max(current.maxMs, Number(milliseconds) || 0);
  timings.set(key, current);
}

function snapshot() {
  return {
    generatedAt: new Date(),
    counters: [...counters].map(([key, value]) => ({ key, value })),
    timings: [...timings].map(([key, value]) => ({ key, ...value, averageMs: value.count ? Math.round(value.totalMs / value.count) : 0 }))
  };
}

function timed(name, labels, work) {
  const started = Date.now();
  return Promise.resolve().then(work).then(result => { observe(name, Date.now() - started, { ...labels, outcome: 'success' }); return result; }, error => { observe(name, Date.now() - started, { ...labels, outcome: 'error' }); increment(`${name}_errors`, labels); throw error; });
}

module.exports = { increment, observe, snapshot, timed };
