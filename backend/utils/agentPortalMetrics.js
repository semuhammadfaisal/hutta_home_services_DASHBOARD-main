const counters = new Map();
const timings = new Map();
const mongoose = require('mongoose');
const AgentPortalMetric = require('../models/AgentPortalMetric');

const day = () => new Date().toISOString().slice(0, 10);
function persist(filter, update) {
  if (mongoose.connection.readyState !== 1) return;
  AgentPortalMetric.updateOne(filter, update, { upsert: true }).catch(() => {});
}

function increment(name, labels = {}) {
  const key = `${name}:${JSON.stringify(labels)}`;
  counters.set(key, (counters.get(key) || 0) + 1);
  persist({ day: day(), kind: 'counter', key }, { $inc: { value: 1 } });
}

function observe(name, milliseconds, labels = {}) {
  const key = `${name}:${JSON.stringify(labels)}`;
  const current = timings.get(key) || { count: 0, totalMs: 0, maxMs: 0 };
  current.count += 1;
  current.totalMs += Number(milliseconds) || 0;
  current.maxMs = Math.max(current.maxMs, Number(milliseconds) || 0);
  timings.set(key, current);
  persist({ day: day(), kind: 'timing', key }, { $inc: { count: 1, totalMs: Number(milliseconds) || 0 }, $max: { maxMs: Number(milliseconds) || 0 } });
}

function snapshot() {
  return {
    generatedAt: new Date(),
    counters: [...counters].map(([key, value]) => ({ key, value })),
    timings: [...timings].map(([key, value]) => ({ key, ...value, averageMs: value.count ? Math.round(value.totalMs / value.count) : 0 }))
  };
}

async function persistentSnapshot() {
  const current = snapshot(); const since = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
  const persisted = mongoose.connection.readyState === 1 ? await AgentPortalMetric.find({ day: { $gte: since } }).sort({ day: -1, key: 1 }).lean() : [];
  return { ...current, persisted: persisted.map(item => ({ day: item.day, kind: item.kind, key: item.key, value: item.value, count: item.count, totalMs: item.totalMs, maxMs: item.maxMs, averageMs: item.count ? Math.round(item.totalMs / item.count) : 0 })) };
}

function timed(name, labels, work) {
  const started = Date.now();
  return Promise.resolve().then(work).then(result => { observe(name, Date.now() - started, { ...labels, outcome: 'success' }); return result; }, error => { observe(name, Date.now() - started, { ...labels, outcome: 'error' }); increment(`${name}_errors`, labels); throw error; });
}

module.exports = { increment, observe, snapshot, persistentSnapshot, timed };
