// mood/writer.js — 情绪账行格式的唯一产出点（2026-12-07 19:10 他定「写侧收成唯一写入器」）。
//
// 分工：
//   store.js 管「怎么落盘」（原子写、追加、目录白名单）；
//   writer.js 管「这一行长什么样」：id、时间、版号、字段名。
// 任何地方直接拼 jsonl 都不允许——缺 id / 缺版号 / 缺 rule 直接抛错。

const PREFIX = { '手标': 'h', '插件': 'p' };

function stamp(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export function newId(src, at = Date.now()) {
  return `${PREFIX[src] || 'x'}-${at}`;
}

export function buildSignal({ src = '插件', at = Date.now(), turn = null, object = '', cause = '', raw = {}, text = '', chg = '' }) {
  return {
    id: newId(src, at), at: stamp(at), src, turn,
    object: object || '', cause: cause || '', text: text || '', chg: chg || '',
    raw: raw || {},
  };
}

export function buildJudge({ src = '插件', at = Date.now(), turn = null, label = null, press = null, intensity = null, because = '', trace = null, rule = 'mood-0.4.1', version = '1.0', chg = '', object = '' }) {
  return {
    id: newId(src, at), at: stamp(at), src, turn,
    label, press, intensity: intensity == null ? press : intensity,
    because: because || '', trace: trace || null,
    rule, '版号': version, chg: chg || '', object: object || '',
  };
}

export function assertRow(kind, row) {
  if (!row || !row.id) throw new Error('账行缺 id');
  if (!row.at) throw new Error('账行缺 at');
  if (kind === 'judges') {
    if (!row.rule) throw new Error('判断行缺 rule');
    if (!row['版号']) throw new Error('判断行缺版号');
  }
  return true;
}

export const FILE = {
  pluginSignal: '读数_插件自动_信号.jsonl',
  pluginJudge: '读数_插件自动_判断.jsonl',
};
