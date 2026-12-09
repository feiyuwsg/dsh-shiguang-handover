import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply } from './index.js';

const defs = new Map();
const ctx = {
  effect: (fn) => fn(),
  tools: { register: (d) => { defs.set(d.name, d); return () => {}; } },
};
apply(ctx);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'persona-'));
const results = [];

results.push(await defs.get('persona_init').execute({ target: tmp }));
results.push(await defs.get('persona_check').execute({ target: tmp }));

// 已有交接，不带 force 应被拒
results.push(await defs.get('persona_init').execute({ target: tmp }));

// 改写现在块
results.push(await defs.get('persona_handover').execute({
  target: tmp,
  stop: '种子包 v0.3.3 已试装',
  next: '等主人试装反馈',
  premise: '发布后再改',
  note: '测试',
}));

const content = fs.readFileSync(path.join(tmp, '内容', '我', '交接.md'), 'utf8');
results.push(await defs.get('persona_check').execute({ target: tmp }));

console.log('TOOLS:', [...defs.keys()].join(','));
console.log('--- init ---');
console.log(results[0]);
console.log('--- check ---');
console.log(results[1].lines.join('\n'));
console.log('--- init again (should refuse) ---');
console.log(results[2]);
console.log('--- handover ---');
console.log(results[3]);
console.log('--- 交接.md ---');
console.log(content);
console.log('--- check 2 ---');
console.log(results[4].lines.join('\n'));
fs.rmSync(tmp, { recursive: true, force: true });
