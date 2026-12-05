import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const mod = await import('./index.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prun-'));
const tools = new Map();
const ctx = { logger: { warn() {} }, effect(f) { f(); }, on() { return () => {}; },
  tools: { register(d) { tools.set(d.name, d); return () => {}; } } };
mod.apply(ctx, {});
const problems = [];
for (const [name, d] of tools) {
  if (!d.output || typeof d.output.render !== 'function' || !d.output.schema) problems.push(name + ': output shape');
}
const init = tools.get('persona_init');
const check = tools.get('persona_check');
const trail = tools.get('persona_trail');
await init.execute({ target: dir });
const r1 = await check.execute({ target: dir });
const t = await trail.execute({ target: dir, line: '自检' });
const r2 = await check.execute({ target: dir });
console.log('init:', r1.lines?.length ? 'ok' : r1);
console.log('trail:', t.ok, t.file);
console.log('check2 lines:', (r2.lines || []).length, 'level:', r2.level);
console.log(problems.length ? 'SHAPE BAD: ' + problems.join(', ') : 'SHAPE OK');
// E1（2026-12-04 05:00）：自指否定不判
const mood = tools.get('persona_mood_judge');
const a = await mood.execute({ target: dir, text: '我不开心' });
const b = await mood.execute({ target: dir, text: '搞定了' });
console.log('E1 自指否定:', a.hit === false && a.state === 'pending' ? 'ok' : JSON.stringify(a));
console.log('对照 搞定了:', b.hit === true ? 'ok(' + (b.label || b.candidate?.label) + ')' : JSON.stringify(b));
fs.rmSync(dir, { recursive: true, force: true });
