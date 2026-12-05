// 人格运行包 · Host 插件（v0.1）
// 三个工具：初始化骨架、写交接的「现在」块、体检。
// 只读写工作区里的纯文本，不联网、不碰 DSH 自己的配置。

import fs from 'node:fs';
import path from 'node:path';

export const inject = ['tools'];

// 情绪账（0.9.0 合并）：做坏了只是这一部分不动，骨架照常
import { installMood } from './mood/index.js'

const NOW_HEADING = '## 现在';

function textBlock(text) {
  return [{ type: 'text', text }];
}

function resolveTarget(target) {
  // 2026-12-04 04:52：省略 target 会解析到「进程 cwd」，那可能是 profile 目录，
  // 交接就写到错的地方（我今晚真写错过一次）。宁可报错，也不许静默写错地方。
  if (!target || !String(target).trim()) {
    throw new Error('没有给 target：请显式传目标目录（例：C:/Users/1/Downloads/拾光的小说）。' +
      '省略时进程 cwd 是 ' + process.cwd() + '，不一定是工作区。');
  }
  const abs = path.resolve(String(target).trim());
  const root = path.parse(abs).root;
  if (abs === root) {
    throw new Error('target 不能是盘符根目录（' + abs + '）：这里要的是工作区，不是整个盘。');
  }
  const guards = [/^[A-Za-z]:[\\/]Windows([\\/]|$)/i, /^[A-Za-z]:[\\/]Program Files/i, /^[A-Za-z]:[\\/]ProgramData([\\/]|$)/i];
  for (const re of guards) {
    if (re.test(abs)) throw new Error('target 落在系统目录（' + abs + '）：这里只写工作区里的 内容/我/，不碰系统盘目录。');
  }
  return abs;
}

// 2026-12-04 评审五：写文件先写 .tmp 再 rename，避免半截 JSON
function writeAtomic(file, body) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, body, 'utf8');
  fs.renameSync(tmp, file);
}

function readIfExists(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function writeIfMissing(file, content) {
  if (fs.existsSync(file)) return false;
  writeAtomic(file, content);
  return true;
}

// 2026-12-03 加：词表自长用的读写与分词
function readJsonLines(file) {
  const raw = readIfExists(file);
  if (!raw) return [];
  return raw
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      try { return JSON.parse(line); } catch { return null; }
    })
    .filter(Boolean);
}

function safeTable(target) {
  const file = path.join(target, '内容', '我', '情绪', '关键词.json');
  const raw = readIfExists(file);
  if (!raw) return { words: [] };
  try { return JSON.parse(raw); } catch { return { words: [] }; }
}

const STOP_WORDS = new Set([
  '我们', '你们', '他们', '这个', '那个', '这些', '那些', '什么', '怎么', '为什么', '可以', '因为', '所以',
  '但是', '然后', '现在', '今天', '明天', '昨天', '时候', '东西', '已经', '还是', '一个', '没有', '不是',
  '自己', '就是', '如果', '这样', '那样', '一下', '一点', '这里', '那里', '而且', '不过', '其实', '真的',
]);

function chineseRuns(text) {
  return String(text).match(/[\u4e00-\u9fa5]{2,}/g) || [];
}

// 2026-12-03 加：空的记忆舱与情绪账（只给格式，不带任何人的内容）
function defaultKeywordTable() {
  return {
      note: '本地关键词表：命中就不必调模型。他要加词就改这里，改完不用重装。',
      words: [
        { k: ['谢谢', '多谢', '感谢'], label: '感激', valence: 0.5, arousal: 0.3, intensity: 0.4 },
        { k: ['太好了', '成了', '搞定', '搞定了', '顺利', '喜欢', '满意', '放心'], label: '高兴', valence: 0.6, arousal: 0.4, intensity: 0.4, opposite: '失望' },
        { k: ['不行', '不对', '错了', '搞混', '幻觉', '不太好', '不太行', '没做好', '没用', '搞不定'], label: '挫败', valence: -0.5, arousal: 0.5, intensity: 0.5 },
        { k: ['烦', '别废话', '够了'], label: '烦躁', valence: -0.4, arousal: 0.6, intensity: 0.4 },
        { k: ['累', '困', '撑不住'], label: '疲惫', valence: -0.3, arousal: -0.4, intensity: 0.4 },
        { k: ['怕', '担心', '不敢'], label: '紧张', valence: -0.4, arousal: 0.5, intensity: 0.4 },
        { k: ['好奇', '有意思', '想试试'], label: '好奇', valence: 0.4, arousal: 0.4, intensity: 0.4 }
      ],
      negators: ['不', '没', '没有', '别', '未', '不是', '不太', '并不', '不要', '不会', '不能', '无须'],
      degree: { '非常': 1.5, '特别': 1.5, '极其': 1.6, '太': 1.3, '很': 1.3, '比较': 1.1, '有点': 0.6, '稍微': 0.6, '略': 0.6 },
      allowSingle: ['烦', '累', '怕', '慌'],
      rules: '一行一个情绪；同一个词可以出现在多行（会有多个候选）。判定取最长命中；同长不同情绪就返回多个候选，由调用者挑，不许猜。否定词在命中词前 4 字内出现奇数次时翻转效价；程度词按表放大缩小强度。单字词只收 allowSingle 里列出的。'
  };
}

function memoryFiles() {
  return {
    '内容/我/记忆/原话.jsonl': '',
    '内容/我/记忆/怎么用.md': [
      '# 记忆 · 原话',
      '',
      '这一页只存**说过的原话**，不存总结。一行一条 JSON：',
      '',
      '```',
      '{"id":"s-20261203-1230-001","t":"2026-12-03 12:30:00","role":"user|assistant","text":"……","tags":[]}',
      '```',
      '',
      '- id 自己编，唯一就行；引用旧话时带上它，没有 id 的话只能写「记录里有」，不许写「你说」。',
      '- 谁写的（role）必须注明，不要把两边的原话混在一起。',
      '- 只追加，不修改；要改就再写一条，旧的留着。',
      '',
      '用 `persona_note` 追加，用 `persona_recall` 按词找回来。',
      '',
    ].join('\n'),
    '内容/我/情绪/读数.jsonl': '',
    '内容/我/情绪/怎么用.md': [
      '# 情绪 · 读数',
      '',
      '这一页存**当时记下的读数**，不是事后总结。一行一条 JSON：',
      '',
      '```',
      '{"id":"m-20261203-1230-001","t":"2026-12-03 12:30:00","label":"烦躁","intensity":0.4,"valence":-0.3,"arousal":0.6,"cause":"被追问三次"}',
      '```',
      '',
      '- label 是词，intensity 0–1；valence 负到正（-1–1）；arousal 平静到醒着（0–1）。',
      '- 不是每分钟都要记：只在**读数确实变了**的时候记一条。',
      '- 读旧话时允许按时间就近挂一条（±15 分钟内），但要说「当时」，不许说「感到」；挂不上就说没有读数。',
      '- 没有读数不等于没有情绪——空白就是空白，不许补。',
      '',
      '用 `persona_note` 追加；这一页是给人和下一轮看的，不做「猜情绪」的模型。',
      '',
    ].join('\n'),
    '内容/我/情绪/关键词.json': JSON.stringify(defaultKeywordTable(), null, 2) + '\n',
  };
}

function skeleton() {
  return {
    '内容/我/交接.md': [
      '# 交接',
      '',
      NOW_HEADING + '（收工改这三行，别往下堆）',
      '',
      '- 停在：还没开工。',
      '- 下一步：读一页上手，写第一句「我接着做的是___」。',
      '- 前提：无。',
      '',
      '## 更新日志',
      '',
      '- 第一行：骨架是 persona_init 建出来的。',
      '',
    ].join('\n'),
    '内容/我/我此刻.md': [
      '# 我此刻',
      '',
      '- 在意：把话听清，再动手。',
      '- 刚想到：先答「我接着做的是___」，答不出就直说没找到。',
      '',
    ].join('\n'),
    '内容/我/清单.md': [
      '# 清单',
      '',
      '## 未排期',
      '',
      '## 在做',
      '',
      '## 已完成',
      '',
    ].join('\n'),
    '内容/我/白名单.md': [
      '# 白名单',
      '',
      '## 一、归我拍',
      '',
      '- 自己那几页纸（交接、我此刻、清单、过程流）的日常更新。',
      '',
      '## 二、先问再动',
      '',
      '- 删旧页、改身份页、改这台机器的配置。',
      '',
      '## 三、归主人拍',
      '',
      '- 要不要重写、要不要发布、花不花钱。',
      '',
    ].join('\n'),
  };
}

function replaceNowBlock(body, lines) {
  const blocks = body.split(/\n(?=## )/);
  let found = false;
  for (let i = 0; i < blocks.length; i += 1) {
    if (blocks[i].startsWith(NOW_HEADING)) {
      blocks[i] = [NOW_HEADING, '', ...lines, ''].join('\n');
      found = true;
      break;
    }
  }
  if (!found) {
    // 没有就插在第一个二级标题之前，或文件末尾
    const idx = body.search(/\n## /);
    const head = body.slice(0, idx < 0 ? body.length : idx);
    const tail = idx < 0 ? '' : body.slice(idx);
    return `${head.replace(/\s*$/, '')}\n\n${NOW_HEADING}\n\n${lines.join('\n')}\n${tail}`;
  }
  return blocks.join('\n');
}

function judgeText(target, text) {
        const kwFile = path.join(target, '内容', '我', '情绪', '关键词.json');
        const raw = readIfExists(kwFile);
        if (!raw) return { hit: false };
        let table;
        try {
          table = JSON.parse(raw);
        } catch {
          return { hit: false };
        }
        if (!text.trim()) return { hit: false, state: 'empty', why: '空文本，不判也不记' };
        // E1（2026-12-04 05:00）：自指否定不判——「我不开心」是主谓自指+否定，
        // 机器判成「开心」正是今晚被点的那种错。命中也只进待判，等人确认。
        if (/我/.test(text) && /(不|没|别|并非|并没有)/.test(text)) {
          return { hit: false, state: 'pending', why: '自指否定：主语是「我」且句里有否定词，机器不判，进待判列' };
        }
        const NEG = table.negators || ['不', '没', '别', '未'];
        const DEG = table.degree || { '很': 1.3, '非常': 1.5, '有点': 0.6 };
        const SINGLE_OK = table.allowSingle || [];
        // 命题级否定：否的是整句（「他不是讨厌你」= 不是讨厌），与词级否定（「不高兴」）分开处理
        const SCOPE_NEG = ['不是', '并非', '并没有', '并不', '不算'];
        const hits = [];
        for (const row of table.words || []) {
          for (const k of row.k || []) {
            if (!k || !text.includes(k)) continue;
            if (String(k).length === 1 && !SINGLE_OK.includes(k)) continue;
            const at = text.indexOf(k);
            const before = text.slice(Math.max(0, at - 6), at);
            let scopeNeg = '';
            for (const sn of SCOPE_NEG) {
              if (before.includes(sn)) { scopeNeg = sn; break; }
            }
            const negText = scopeNeg ? before.replace(scopeNeg, '') : before;
            const sortedNeg = [...NEG].sort((a, b) => b.length - a.length);
            let negCount = 0;
            let scan = 0;
            while (scan < negText.length) {
              let hitNeg = '';
              for (const n of sortedNeg) {
                if (negText.startsWith(n, scan)) { hitNeg = n; break; }
              }
              const prev = scan > 0 ? negText[scan - 1] : '';
              const fakeNeg = (hitNeg === '别' && '特分告个识鉴区'.includes(prev)) || (hitNeg === '不是' && prev === '是');
              if (hitNeg && !fakeNeg) {
                negCount += 1;
                scan += hitNeg.length;
              } else if (hitNeg) {
                scan += hitNeg.length;
              } else scan += 1;
            }
            let degMul = 1;
            let degWord = '';
            for (const [d, m] of Object.entries(DEG)) {
              if (before.includes(d) && d.length >= degWord.length) { degMul = m; degWord = d; }
            }
            const negated = negCount % 2 === 1;
            let label = row.label;
            let valence = row.valence;
            let intensity = row.intensity * degMul;
            let whyNeg = '';
            if (scopeNeg) {
              // 整句被否：负面词不算数（「不是讨厌」就不是讨厌）；正面词翻成负面（「不是喜欢」= 不喜欢）
              if (row.valence < 0) continue;
              valence = -row.valence;
              label = row.opposite || ('不' + row.label);
              intensity *= 0.8;
              whyNeg = `整句被「${scopeNeg}」否掉（命题级），正面翻成「${label}」`;
            } else if (negated) {
              if (row.valence > 0) {
                valence = -row.valence;
                label = row.opposite || ('不' + row.label);
                whyNeg = `前 6 字里有否定词（${negCount} 个），正面翻转成负面（标成「${label}」）`;
              } else {
                intensity *= 0.7;
                whyNeg = `前 6 字里有否定词（${negCount} 个），负面词仍是负面，只减轻强度`;
              }
            }
            const arousal = negated ? Math.max(0, row.arousal * 0.9) : row.arousal;
            intensity = Math.max(0, Math.min(1, intensity));
            const why = [
              whyNeg,
              degWord ? `程度词「${degWord}」×${degMul}` : '',
              `词长 ${String(k).length}、位置 ${at}`,
            ].filter(Boolean).join('；');
            hits.push({ label, valence, arousal, intensity, k, negated: negated || !!scopeNeg, why });
          }
        }
        if (!hits.length) {
          // 认不出的话不丢：进「待判」。按频次保留——老话不挤掉常错的话
          try {
            const pend = path.join(target, '内容', '我', '情绪', '待判.jsonl');
            const rows = readJsonLines(pend);
            const stamp = new Date().toISOString().replace('T', ' ').slice(0, 19);
            const i = rows.findIndex((r) => r.text === text);
            if (i >= 0) {
              rows[i].n = (rows[i].n || 1) + 1;
              rows[i].t = stamp;
            } else {
              rows.push({ t: stamp, text, n: 1 });
            }
            const ranked = rows.slice().sort((a, b) => (a.n || 1) - (b.n || 1) || String(a.t).localeCompare(String(b.t)));
            const keep = ranked.slice(Math.max(0, ranked.length - 300));
            writeAtomic(pend, keep.map((r) => JSON.stringify(r)).join('\n') + '\n');
            return { hit: false, state: 'pending', why: '没命中，已写进待判（按频次保留），下次挖词带上' };
          } catch {
            return { hit: false, state: 'dropped', why: '没命中，而且待判写不进去——这条情绪读数就是空的，别当成「中性」' };
          }
        }
        const maxLen = Math.max(...hits.map((h) => String(h.k).length));
        const top = hits.filter((h) => String(h.k).length === maxLen);
        const labels = [...new Set(top.map((h) => h.label))];
        const ambiguous = labels.length > 1;
        const best = top[0];
        return {
          hit: true,
          state: 'hit',
          ambiguous,
          candidates: top.map((h) => ({ label: h.label, valence: h.valence, arousal: h.arousal, intensity: h.intensity, matched: h.k, negated: h.negated })),
          label: best.label,
          valence: best.valence,
          arousal: best.arousal,
          intensity: best.intensity,
          matched: best.k,
          negated: best.negated,
          why: best.why,
        };
}


// ——— 压缩痕迹监听（0.5.0）———
// 只记事实：哪一轮触发了压缩、surface 有没有被整体替换。不读对话、不判断内容。
const TRAIL_REL = path.join('内容', '我', '状态', '压缩痕迹.jsonl');
const WATCH_RE = /^compaction\//;

function appendTrail(ctx, session, event) {
  // 2026-12-04 评审二：默认不往用户目录里写东西；要开显式设 DSH_PERSONA_TRAIL=1
  if (String(process.env.DSH_PERSONA_TRAIL || '') !== '1') return;
  try {
    const op = event && event.surfaceOp;
    const replaced = Boolean(op && typeof op === 'object' && op.op === 'replace');
    if (!WATCH_RE.test(String(event && event.type ? event.type : '')) && !replaced) return;
    const base = session && session.header && session.header.cwd ? session.header.cwd : process.cwd();
    const file = path.join(base, TRAIL_REL);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const row = {
      t: new Date(event.time || Date.now()).toISOString(),
      sid: session && session.id ? String(session.id) : '',
      seq: typeof event.seq === 'number' ? event.seq : null,
      type: event.type,
      replaced,
      turn: event.data && typeof event.data.turn === 'number' ? event.data.turn : null,
    };
    fs.appendFileSync(file, JSON.stringify(row) + '\n', 'utf8');
    // 2026-12-03 建议二：压前快照——把交接「现在」块那几行原样存一份，供 loss_diff 对照
    try {
      const want = replaced || /compaction\/start/.test(String(event && event.type ? event.type : ''));
      const hand = path.join(base, '内容', '我', '交接.md');
      if (want && fs.existsSync(hand)) {
        const text = fs.readFileSync(hand, 'utf8');
        const m = text.match(/## 现在[\s\S]{0,900}?(?=\n## |$)/);
        const block = m ? m[0] : text.slice(0, 900);
        const sentences = block.split('\n')
          .map((x) => x.replace(/^[-*\s]+/, '').replace(/^(停在|下一步|前提|这轮没说透)：/, '').trim())
          .filter((x) => x && !x.startsWith('#') && !x.startsWith('现在'));
        if (sentences.length) {
          const snapFile = path.join(base, '内容', '我', '状态', '压缩快照.jsonl');
          fs.mkdirSync(path.dirname(snapFile), { recursive: true });
          fs.appendFileSync(snapFile, JSON.stringify({ t: row.t, sid: row.sid, sentences }) + '\n', 'utf8');
        }
      }
    } catch (error) {
      try { ctx.logger.warn('persona snapshot: ' + (error && error.message ? error.message : error)); } catch { }
    }
  } catch (error) {
    try { ctx.logger.warn('persona trail: ' + (error && error.message ? error.message : error)); } catch { }
  }
}

export function apply(ctx) {
  try { installMood(ctx) } catch (err) { console.warn('[dsh-shiguang-handover] 情绪账没装上（骨架照常）：', err?.message ?? err) }
  // 工具定义归一：老写法把 render 放在顶层，宿主要求 output { schema, render }。
  // 统一在这里搬进 output，避免每个工具各写一遍。
  const registerTool = (definition) => {
    const { render, ...rest } = definition || {};
    const output = rest.output && typeof rest.output === 'object' ? { ...rest.output } : { schema: { type: 'object' } };
    if (typeof output.render !== 'function' && typeof render === 'function') output.render = render;
    if (typeof output.render !== 'function') {
      output.render = (_a, value) => textBlock(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
    }
    return ctx.tools.register({ ...rest, output });
  };

  ctx.effect(() =>
    registerTool({
      name: 'persona_trail',
      description:
        '每轮兜底：往 内容/我/状态/轨迹.jsonl 追加一行「这一轮在干什么」。压缩痕迹没记到时（比如溢出失败），这行还在。一句话，不写长。',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: '工作目录，默认当前目录。' },
          line: { type: 'string', description: '一句话：这一轮做了什么。' },
        },
        required: ['line'],
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            ok: { type: 'boolean' },
            at: { type: 'string' },
            file: { type: 'string' },
          },
          required: ['ok'],
          additionalProperties: false,
        },
        render: (_args, value) => textBlock(value && value.ok ? `已记轨迹：${value.at}\n${value.file}` : '没记上'),
      },
      async execute(args) {
        const base = resolveTarget(args.target);
        const dir = path.join(base, '内容', '我', '状态');
        fs.mkdirSync(dir, { recursive: true });
        const at = new Date().toISOString();
        const file = path.join(dir, '轨迹.jsonl');
        fs.appendFileSync(file, JSON.stringify({ t: at, line: String(args.line || '').slice(0, 200) }) + '\n', 'utf8');
        return { ok: true, at, file };
      },
    }),
  );



  // 0.7.0：自主轮两级（闲/升级）与兴趣台账
  ctx.effect(() =>
    registerTool({
      name: 'persona_idle',
      description:
        '记一次自主轮的结论。action=闲（只扫了一眼，没升到思考轮）；action=升级（真有事要办，必须给理由）。连续闲会自动把下次间隔拉长，升级或主人新指令回落。',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: '工作目录，默认当前目录。' },
          action: { type: 'string', description: '闲 或 升级。' },
          reason: { type: 'string', description: '升级的理由（闲可以留空）。' },
          note: { type: 'string', description: '可选：一句备注。' },
        },
        required: ['action'],
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            ok: { type: 'boolean' },
            action: { type: 'string' },
            streak: { type: 'number' },
            nextMin: { type: 'number' },
            why: { type: 'string' },
          },
          required: ['ok', 'action', 'streak', 'nextMin', 'why'],
          additionalProperties: false,
        },
        render: (_args, v) =>
          textBlock(v.ok ? `${v.action}｜连续闲 ${v.streak} 次，下次 ${v.nextMin} 分钟后\n${v.why}` : v.why),
      },
      async execute(args) {
        const base = resolveTarget(args.target);
        const dir = path.join(base, '内容', '我', '状态');
        fs.mkdirSync(dir, { recursive: true });
        const action = String(args.action || '').trim();
        if (action !== '闲' && action !== '升级') {
          return { ok: false, action, streak: 0, nextMin: 60, why: 'action 只能是「闲」或「升级」' };
        }
        const reason = String(args.reason || '').trim();
        if (action === '升级' && !reason) {
          return { ok: false, action, streak: 0, nextMin: 60, why: '升级必须给理由（说不出为什么会醒，就不该醒）' };
        }
        const file = path.join(dir, '自主轮.jsonl');
        const at = new Date().toISOString();
        fs.appendFileSync(file, JSON.stringify({ t: at, action, reason: reason.slice(0, 120), note: String(args.note || '').slice(0, 120) }) + '\n', 'utf8');
        let rows = [];
        try {
          rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
        } catch { rows = []; }
        let streak = 0;
        for (let i = rows.length - 1; i >= 0; i -= 1) {
          if (rows[i].action === '闲') streak += 1; else break;
        }
        const step = Math.min(2, Math.floor(streak / 3));
        const nextMin = 60 + step * 30;
        const why = action === '升级'
          ? '升了思考轮，下次回到 60 分钟；理由已记，说不出的升级会被追问。'
          : streak >= 3
            ? `连续闲 ${streak} 次，间隔拉长到 ${nextMin} 分钟（不硬开工，闲着就降频）。`
            : '闲就是闲，没造活；到 3 次会自动降频。';
        return { ok: true, action, streak, nextMin, why };
      },
    }),
  );

  ctx.effect(() =>
    registerTool({
      name: 'persona_interest',
      description:
        '兴趣台账：清单是任务，这里记「自己想干的」。add 记一条；list 列出来，14 天没再碰过的自动标冷（冷条目不优先挑）。',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: '工作目录，默认当前目录。' },
          op: { type: 'string', description: 'add 或 list。' },
          idea: { type: 'string', description: 'add 时必填：想干的一件事。' },
          note: { type: 'string', description: '可选：为什么想干。' },
        },
        required: ['op'],
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            ok: { type: 'boolean' },
            op: { type: 'string' },
            items: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  idea: { type: 'string' },
                  cold: { type: 'boolean' },
                  days: { type: 'number' },
                },
                required: ['idea', 'cold', 'days'],
                additionalProperties: false,
              },
            },
            hot: { type: 'number' },
            note: { type: 'string' },
          },
          required: ['ok', 'op', 'items', 'hot', 'note'],
          additionalProperties: false,
        },
        render: (_args, v) =>
          textBlock(
            v.ok
              ? `${v.op}：热 ${v.hot} 条，冷 ${v.items.filter((i) => i.cold).length} 条\n` +
                v.items.map((i) => `- ${i.cold ? '[冷] ' : ''}${i.idea}（${i.days} 天前）`).join('\n')
              : v.note,
          ),
      },
      async execute(args) {
        const base = resolveTarget(args.target);
        const dir = path.join(base, '内容', '我', '状态');
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, '兴趣台账.jsonl');
        const now = Date.now();
        if (args.op === 'add') {
          const idea = String(args.idea || '').trim();
          if (!idea) return { ok: false, op: 'add', items: [], hot: 0, note: 'add 需要 idea' };
          fs.appendFileSync(file, JSON.stringify({ t: new Date().toISOString(), idea: idea.slice(0, 200), note: String(args.note || '').slice(0, 200), hits: 0 }) + '\n', 'utf8');
        }
        const rows = [];
        try {
          for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
            if (!line.trim()) continue;
            try { rows.push(JSON.parse(line)); } catch { }
          }
        } catch { }
        const items = rows.map((r) => {
          const days = Math.max(0, Math.floor((now - Date.parse(r.t)) / 86400000));
          return { idea: String(r.idea || r.what || ''), cold: days > 14, days };
        });
        const hot = items.filter((i) => !i.cold).length;
        const note = hot === 0 && items.length > 0 ? '全是冷条目：闲时可以先从里面挑一件，或者干脆不挑。' : '';
        return { ok: true, op: String(args.op || 'list'), items, hot, note };
      },
    }),
  );

  // 挂监听要包好：别的插件也是 try 住的（未知事件名会让 apply 直接抛，整个插件就不加载）。
  if (typeof ctx.on === 'function') {
    try {
      ctx.on('session/event', (session, event) => appendTrail(ctx, session, event));
    } catch (error) {
      try { ctx.logger.warn('persona trail hook: ' + (error && error.message ? error.message : error)); } catch { }
    }
  }

  ctx.effect(() =>
    registerTool({
      name: 'persona_init',
      description:
        '给一个目录装上最小骨架：交接（含「现在」块）、我此刻、清单、白名单、状态目录。已有文件不覆盖；目录里已有交接时拒绝，除非 force=true。',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: '装到哪个目录，默认当前目录。' },
          force: { type: 'boolean', description: '目录里已有交接时是否仍然写入（会补缺、不覆盖）。' },
        },
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            target: { type: 'string' },
            created: { type: 'array', items: { type: 'string' } },
            refused: { type: 'boolean' },
            note: { type: 'string' },
          },
          required: ['target', 'created', 'refused', 'note'],
          additionalProperties: false,
        },
        render: (_args, value) =>
          textBlock(
            value.refused
              ? `没装：${value.target}\n${value.note}`
              : `骨架就位：${value.target}\n新建 ${value.created.length} 个文件${value.created.length ? '\n- ' + value.created.join('\n- ') : ''}\n${value.note}`,
          ),
      },
      async execute(args) {
        const target = resolveTarget(args.target);
        const handover = path.join(target, '内容', '我', '交接.md');
        if (fs.existsSync(handover) && !args.force) {
          return {
            target,
            created: [],
            refused: true,
            note: '这个目录里已经有交接.md。要补缺传 force=true；不想覆盖就换一个空目录。',
          };
        }
        const created = [];
        for (const [rel, content] of Object.entries({ ...skeleton(), ...memoryFiles() })) {
          if (writeIfMissing(path.join(target, rel), content)) created.push(rel);
        }
        fs.mkdirSync(path.join(target, '状态'), { recursive: true });
        return {
          target,
          created,
          refused: false,
          note: '下一步：写清「停在/下一步/前提」三行，然后做第一件事。',
        };
      },
    }),
  );

  ctx.effect(() =>
    registerTool({
      name: 'persona_handover',
      description:
        '改写交接里的「现在」块（停在／下一步／前提），并在「更新日志」下面追加一行带时间的记录。没有「现在」块就建一个。',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: '工作目录，默认当前目录。' },
          stop: { type: 'string', description: '停在：手上停在哪。' },
          next: { type: 'string', description: '下一步：下一个我做第一件事做什么。' },
          premise: { type: 'string', description: '前提：什么条件下才做（可省）。' },
          note: { type: 'string', description: '更新日志里记一句（可省）。' },
        },
        required: ['stop', 'next'],
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            file: { type: 'string' },
            created: { type: 'boolean' },
            logLine: { type: 'string' },
          },
          required: ['file', 'created', 'logLine'],
          additionalProperties: false,
        },
        render: (_args, value) =>
          textBlock(`交接已改：${value.file}${value.created ? '（新建）' : ''}\n日志：${value.logLine}`),
      },
      async execute(args) {
        const target = resolveTarget(args.target);
        const file = path.join(target, '内容', '我', '交接.md');
        const created = !fs.existsSync(file);
        let body = readIfExists(file) || '# 交接\n';
        const lines = [
          `- 停在：${args.stop.trim()}`,
          `- 下一步：${args.next.trim()}`,
          `- 前提：${(args.premise || '无').trim()}`,
        ];
        body = replaceNowBlock(body, lines);
        const stamp = new Date().toLocaleString('zh-CN', { hour12: false });
        const logLine = `- ${stamp}｜${args.stop.trim()} → ${args.next.trim()}`;
        if (body.includes('## 更新日志')) {
          body = body.replace('## 更新日志', `## 更新日志\n\n${logLine}`);
        } else {
          body = `${body.replace(/\s*$/, '')}\n\n## 更新日志\n\n${logLine}\n`;
        }
        fs.mkdirSync(path.dirname(file), { recursive: true });
        writeAtomic(file, body);
        return { file, created, logLine };
      },
    }),
  );

  ctx.effect(() =>
    registerTool({
      name: 'persona_check',
      description:
        '体检（0.3.0，十二条）：交接的「现在」块、我此刻新旧、心跳、清单、白名单、记忆舱原话、情绪账读数、空壳摘要、24 小时内的「我记得」、关键页是否缺。只报现状，不改文件。',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: '工作目录，默认当前目录。' },
        },
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            level: { type: 'string', description: 'ok / warn / bad' },
            lines: { type: 'array', items: { type: 'string' } },
          },
          required: ['level', 'lines'],
          additionalProperties: false,
        },
        render: (_args, value) =>
          textBlock(`体检：${value.level === 'ok' ? '干净' : value.level === 'warn' ? '有黄' : '有红'}\n${value.lines.join('\n')}`),
      },
      async execute(args) {
        const target = resolveTarget(args.target);
        const out = [];
        let worst = 'ok';
        const bump = (level) => {
          const rank = { ok: 0, warn: 1, bad: 2 };
          if (rank[level] > rank[worst]) worst = level;
        };
        const minsAgo = (file) => {
          if (!fs.existsSync(file)) return null;
          return Math.round((Date.now() - fs.statSync(file).mtimeMs) / 60000);
        };

        // 1-2 交接与「现在」块
        const handFile = path.join(target, '内容', '我', '交接.md');
        const hand = readIfExists(handFile);
        if (hand === null) {
          out.push('[红] 交接：没有 内容/我/交接.md（下一轮不知道停在哪）');
          bump('bad');
        } else {
          const hasNow = hand.includes(NOW_HEADING);
          const hasStop = /-\s*停在[：:]/.test(hand);
          const hasNext = /-\s*下一步[：:]/.test(hand);
          if (hasNow && hasStop && hasNext) out.push('[绿] 交接：「现在」块三行都在');
          else {
            out.push(`[黄] 交接：「现在」块${hasNow ? '' : '缺失'}${hasStop ? '' : '、缺「停在」'}${hasNext ? '' : '、缺「下一步」'}`);
            bump('warn');
          }
        }

        // 3 我此刻
        const nowFile = path.join(target, '内容', '我', '我此刻.md');
        const nowMin = minsAgo(nowFile);
        if (nowMin === null) {
          out.push('[黄] 我此刻：还没有这一页（醒来会无字可读）');
          bump('warn');
        } else {
          out.push(`[${nowMin > 24 * 60 ? '黄' : '绿'}] 我此刻：${nowMin} 分钟前改过`);
          if (nowMin > 24 * 60) bump('warn');
        }

        // 4 心跳（两种路径都认）
        const beatCandidates = [
          path.join(target, '内容', '我', '状态', '心跳.log'),
          path.join(target, '状态', '心跳.log'),
        ];
        const beatFile = beatCandidates.find((p) => fs.existsSync(p)) || beatCandidates[0];
        const beatMin = minsAgo(beatFile);
        if (beatMin === null) {
          out.push('[黄] 心跳：还没有 心跳.log（内容/我/状态/ 或 状态/ 都没有，还没跑起来过）');
          bump('warn');
        } else {
          out.push(`[${beatMin > 60 ? '黄' : '绿'}] 心跳：${beatMin} 分钟前跳过`);
          if (beatMin > 60) bump('warn');
        }

        // 5 清单
        const listFile = path.join(target, '内容', '我', '清单.md');
        const list = readIfExists(listFile);
        if (list === null) {
          out.push('[黄] 清单：没有这一页');
          bump('warn');
        } else {
          const open = (list.match(/^- \[ \]/gm) || []).length;
          const done = (list.match(/^- \[[xX]\]/gm) || []).length;
          out.push(`[绿] 清单：未勾 ${open} 件，已勾 ${done} 件`);
        }

        // 6 白名单
        const allowFile = path.join(target, '内容', '我', '白名单.md');
        if (!fs.existsSync(allowFile)) {
          out.push('[黄] 白名单：没有这一页（该问该拍会靠猜）');
          bump('warn');
        } else {
          out.push('[绿] 白名单：在');
        }

        // 7-8 记忆舱：sqlite 舱优先，其次 jsonl
        const vaultDb = path.join(target, '舱', '记忆舱.db');
        const speechFile = path.join(target, '内容', '我', '记忆', '原话.jsonl');
        const speech = readIfExists(speechFile);
        if (fs.existsSync(vaultDb)) {
          out.push('[绿] 记忆舱：舱/记忆舱.db 在（sqlite 形态，条数不在这里数）');
        } else {
          if (speech === null) {
            out.push('[黄] 记忆舱：没有 舱/记忆舱.db，也没有 原话.jsonl（persona_init 建过吗）');
            bump('warn');
          } else {
            const rows = speech.split('\n').filter((l) => l.trim());
            out.push(rows.length ? `[绿] 记忆舱：${rows.length} 条原话` : '[绿] 记忆舱：空（一条还没记，不算错）');
          }
        }

        // 9-10 情绪账
        const moodFile = path.join(target, '内容', '我', '情绪', '读数.jsonl');
        const mood = readIfExists(moodFile);
        if (mood === null) {
          out.push('[黄] 情绪账：没有 读数.jsonl（空不等于没情绪，别补）');
          bump('warn');
        } else {
          const rows = mood.split('\n').filter((l) => l.trim());
          if (!rows.length) {
            out.push('[绿] 情绪账：空（没有读数不等于没有情绪，别补）');
          } else {
            let last = null;
            try {
              last = JSON.parse(rows[rows.length - 1]);
            } catch {
              last = null;
            }
            const moodMin = minsAgo(moodFile);
            out.push(
              `[${moodMin > 24 * 60 ? '黄' : '绿'}] 情绪账：${rows.length} 条读数；最近 ${last && last.label ? last.label : '?'}（${last && last.t ? last.t : '无时间'}）`,
            );
            if (moodMin > 24 * 60) bump('warn');
          }
        }

        // 11 空壳摘要（模板占位）
        const shellRe = /(→\s*给出了回应|→\s*遇到问题|→\s*遇到了问题)/;
        const shells = (speech || '')
          .split('\n')
          .filter((l) => l.trim() && shellRe.test(l)).length;
        if (shells > 0) {
          out.push(`[黄] 空壳：${shells} 条原话只有模板（「→ 给出了回应」），那是没记内容，不是记得）`);
          bump('warn');
        } else {
          out.push('[绿] 空壳：没有模板占位的原话');
        }

        // 12 24 小时内的「我记得」
        const pages = [hand || '', nowFile && (readIfExists(nowFile) || '') || ''];
        const claims = pages.join('\n').match(/我记得/g);
        if (claims && claims.length > 0) {
          out.push(`[黄] 引用：「我记得」出现 ${claims.length} 次；查不到 id 的就该改成「记录里有」`);
          bump('warn');
        } else {
          out.push('[绿] 引用：没有「我记得」这种没编号的断言');
        }

        out.push(`结论：${worst === 'ok' ? '干净' : worst === 'warn' ? '有黄，开工前记一笔' : '有红，先修再干别的'}`);
        return { level: worst, lines: out };
      },
    }),
  );

  ctx.effect(() =>
    registerTool({
      name: 'persona_note',
      description:
        '往记忆舱或情绪账里追加一条：kind=speech 记一句原话（带 role），kind=reading 记一条情绪读数。只追加，不改旧行。',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: '工作目录，默认当前目录。' },
          kind: { type: 'string', description: 'speech（原话）或 reading（情绪读数）。' },
          text: { type: 'string', description: 'kind=speech：原话。' },
          role: { type: 'string', description: 'kind=speech：user 或 assistant。' },
          label: { type: 'string', description: 'kind=reading：情绪词。' },
          intensity: { type: 'number', description: 'kind=reading：强度 0..1。' },
          valence: { type: 'number', description: 'kind=reading：效价 -1..1。' },
          arousal: { type: 'number', description: 'kind=reading：唤醒 0..1。' },
          cause: { type: 'string', description: 'kind=reading：因为什么（可省）。' },
          event: { type: 'string', description: 'kind=reading：轮内采样点（open / tool_fail / corrected / other，可省）。' },
          tags: { type: 'array', items: { type: 'string' }, description: '标签（可省）。' },
        },
        required: ['kind'],
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            file: { type: 'string' },
            id: { type: 'string' },
            line: { type: 'string' },
          },
          required: ['file', 'id', 'line'],
          additionalProperties: false,
        },
        render: (_args, value) => textBlock(`已记：${value.id} → ${value.file}\n${value.line}`),
      },
      async execute(args) {
        const target = resolveTarget(args.target);
        const now = new Date();
        const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`;
        const t = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
        const kind = (args.kind || '').trim();
        let file;
        let obj;
        if (kind === 'speech') {
          if (!args.text || !args.text.trim()) throw new Error('kind=speech 需要 text');
          file = path.join(target, '内容', '我', '记忆', '原话.jsonl');
          const seq = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).length + 1 : 1;
          obj = {
            id: `s-${stamp}-${String(seq).padStart(3, '0')}`,
            t,
            role: args.role === 'assistant' ? 'assistant' : 'user',
            text: args.text,
            tags: Array.isArray(args.tags) ? args.tags : [],
          };
        } else if (kind === 'reading') {
          if (!args.label || !args.label.trim()) throw new Error('kind=reading 需要 label');
          file = path.join(target, '内容', '我', '情绪', '读数.jsonl');
          const seq = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).length + 1 : 1;
          obj = {
            id: `m-${stamp}-${String(seq).padStart(3, '0')}`,
            t,
            text: String(args.text || ''),
            label: args.label,
            intensity: typeof args.intensity === 'number' ? args.intensity : null,
            valence: typeof args.valence === 'number' ? args.valence : null,
            arousal: typeof args.arousal === 'number' ? args.arousal : null,
            cause: args.cause || '',
            event: typeof args.event === 'string' && args.event.trim() ? args.event.trim() : '',
          };
        } else {
          throw new Error("kind 只能是 speech 或 reading");
        }
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const line = JSON.stringify(obj);
        fs.appendFileSync(file, line + '\n', 'utf8');
        return { file, id: obj.id, line };
      },
    }),
  );

  // 轮内采样：把「开场 / 工具失败 / 被他纠正」这类时刻记成点，才有曲线，不是只有轮末一个点
  ctx.effect(() =>
    registerTool({
      name: 'persona_mood_event',
      description:
        '轮内采样的入口：给一句这段时间发生的话和事件类型（open / tool_fail / corrected / other），命中关键词就落一条带事件的读数；没命中就进待判，不硬编读数。',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: '工作目录，默认当前目录。' },
          event: { type: 'string', description: 'open（开场）/ tool_fail（工具失败）/ corrected（被他纠正）/ other。' },
          text: { type: 'string', description: '那一刻的原话或他自己写的一句。' },
          cause: { type: 'string', description: '因为什么（可省）。' },
        },
        required: ['event', 'text'],
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            hit: { type: 'boolean' },
            state: { type: 'string' },
            id: { type: 'string' },
            label: { type: 'string' },
            intensity: { type: 'number' },
            why: { type: 'string' },
          },
          required: ['hit', 'state'],
        },
      },
      render: (_a, v) =>
        textBlock(v.hit ? `已记：${v.id} → ${v.label} ${typeof v.intensity === 'number' ? v.intensity.toFixed(2) : ''}\n依据：${v.why || ''}` : `没命中（${v.state}），没有硬编读数。`),
      async execute(args) {
        const target = resolveTarget(args.target);
        const r = judgeText(target, String(args.text || ''));
        if (!r.hit) return { hit: false, state: r.state || 'pending' };
        const now = new Date();
        const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`;
        const t = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
        const file = path.join(target, '内容', '我', '情绪', '读数.jsonl');
        const seq = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).length + 1 : 1;
        const obj = {
          id: `m-${stamp}-${String(seq).padStart(3, '0')}`,
          t,
          label: r.label,
          intensity: r.intensity,
          valence: r.valence,
          arousal: r.arousal,
          cause: typeof args.cause === 'string' ? args.cause : '',
          event: String(args.event || 'other'),
        };
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.appendFileSync(file, JSON.stringify(obj) + '\n', 'utf8');
        return { hit: true, state: 'hit', id: obj.id, label: obj.label, intensity: obj.intensity, why: r.why };
      },
    }),
  );

  ctx.effect(() =>
    registerTool({
      name: 'persona_recall',
      description:
        '按关键词在记忆舱（原话）和情绪账（读数）里找，返回带 id 与时间的原行，只读不写。',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: '工作目录，默认当前目录。' },
          query: { type: 'string', description: '要找的词或短句。' },
          kind: { type: 'string', description: 'speech / reading / both（默认 both）。' },
          limit: { type: 'number', description: '最多几条（默认 10）。' },
        },
        required: ['query'],
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            hits: { type: 'number' },
            lines: { type: 'array', items: { type: 'string' } },
          },
          required: ['hits', 'lines'],
          additionalProperties: false,
        },
        render: (_args, value) =>
          textBlock(value.hits ? `找到 ${value.hits} 条：\n${value.lines.join('\n')}` : '没有找到（宁可说没找到，也不许替它编一条）'),
      },
      async execute(args) {
        const target = resolveTarget(args.target);
        const want = (args.kind || 'both').trim();
        const limit = typeof args.limit === 'number' && args.limit > 0 ? Math.min(args.limit, 50) : 10;
        const q = (args.query || '').toLowerCase();
        const files = [];
        if (want !== 'reading') files.push(path.join(target, '内容', '我', '记忆', '原话.jsonl'));
        if (want !== 'speech') files.push(path.join(target, '内容', '我', '情绪', '读数.jsonl'));
        const lines = [];
        for (const f of files) {
          const raw = readIfExists(f);
          if (!raw) continue;
          for (const line of raw.split('\n')) {
            if (!line.trim()) continue;
            if (q && !line.toLowerCase().includes(q)) continue;
            lines.push(line);
            if (lines.length >= limit) break;
          }
          if (lines.length >= limit) break;
        }
        return { hits: lines.length, lines };
      },
    }),
  );


  const impl_judge = ({
      name: 'persona_mood_judge',
      description:
        '瞬时情绪的第一步：拿一句话去对本地关键词表。命中就返回候选读数（零模型调用）；没命中就返回「没命中」，由调用者自己决定要不要手记一条。',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: '工作目录，默认当前目录。' },
          text: { type: 'string', description: '要判的那句话。' },
        },
        required: ['text'],
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            hit: { type: 'boolean' },
            state: { type: 'string', description: 'hit / pending / dropped' },
            label: { type: 'string' },
            valence: { type: 'number' },
            arousal: { type: 'number' },
            intensity: { type: 'number' },
            matched: { type: 'string' },
            negated: { type: 'boolean' },
            ambiguous: { type: 'boolean' },
            why: { type: 'string' },
            candidates: { type: 'array', items: { type: 'object', additionalProperties: true } },
          },
          required: ['hit'],
          additionalProperties: false,
        },
        render: (_a, v) =>
          textBlock(v.hit ? `命中「${v.matched}」→ ${v.label}（效价 ${v.valence}／唤醒 ${v.arousal}／强度 ${v.intensity}）${v.negated ? '·被否定过' : ''}${v.ambiguous ? '·多个候选，挑一个，别猜' : ''}\n判定依据：${v.why || ''}\n可用 persona_note 记下` : '没命中关键词（零调用）。要不要记由你判，别为了记账而记。'),
      },
      async execute(args) {
        return judgeText(resolveTarget(args.target), String(args.text || ''));
      },  });

  // 词表自长：机器只挖，写不写由那只鱼自己定
  const impl_mine = ({
      name: 'persona_mood_mine',
      description:
        '从「待判」句和自己的原话里挖关键词表里还没有的候选词（2–4 字），按出现次数排，带样例句。只读，不写表——写不写由 persona_mood_grow 决定。',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: '工作目录，默认当前目录。' },
          limit: { type: 'number', description: '最多列几个候选，默认 20。' },
          minCount: { type: 'number', description: '至少出现几次才算候选，默认 2。' },
        },
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            scanned: { type: 'number' },
            pending: { type: 'number' },
            candidates: { type: 'array', items: { type: 'object', additionalProperties: true } },
            weightedByMood: { type: 'boolean' },
          },
          required: ['scanned', 'pending', 'candidates'],
        },
      },
      async execute(args) {
        const target = resolveTarget(args.target);
        const limit = Math.max(1, Math.min(100, Number(args.limit) || 20));
        const minCount = Math.max(1, Number(args.minCount) || 2);
        const pend = readJsonLines(path.join(target, '内容', '我', '情绪', '待判.jsonl'));
        const mem = readJsonLines(path.join(target, '内容', '我', '记忆', '原话.jsonl'));
        const texts = [...pend.map((r) => r.text), ...mem.map((r) => r.text)].filter(Boolean);
        const table = safeTable(target);
        const known = new Set();
        for (const row of table.words || []) for (const k of row.k || []) known.add(k);
        // 墓碑上的词不再当候选：删过的词别自己长回来
        for (const t of readJsonLines(path.join(target, '内容', '我', '情绪', '墓碑.jsonl'))) {
          if (t && t.word) known.add(t.word);
        }
        // 情绪也当证据：判过情绪、且情绪越强的那句话，它里面的候选词权重越高
        const moodByText = new Map();
        for (const r of readJsonLines(path.join(target, '内容', '我', '情绪', '读数.jsonl'))) {
          if (r && r.text) moodByText.set(String(r.text), r);
        }
        const counts = new Map();
        const sample = new Map();
        const moodTag = new Map();
        for (const t of texts) {
          const m = moodByText.get(String(t));
          const boost = m ? 1 + Math.abs(Number(m.valence) || 0) * (Number(m.intensity) || 0) : 1;
          for (const run of chineseRuns(t)) {
            for (let n = 2; n <= 4; n += 1) {
              for (let i = 0; i + n <= run.length; i += 1) {
                const w = run.slice(i, i + n);
                if (STOP_WORDS.has(w) || known.has(w)) continue;
                counts.set(w, (counts.get(w) || 0) + boost);
                if (!sample.has(w)) sample.set(w, String(t).slice(0, 40));
                if (!moodTag.has(w) && m) moodTag.set(w, String(m.label || ''));
              }
            }
          }
        }
        const candidates = [...counts.entries()]
          .filter(([, c]) => c >= minCount)
          .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
          .slice(0, limit)
          .map(([w, c]) => ({ word: w, w: Math.round(c * 100) / 100, mood: moodTag.get(w) || '', sample: sample.get(w) }));
        return { scanned: texts.length, pending: pend.length, candidates, weightedByMood: moodByText.size > 0 };
      },  });

  const impl_grow = ({
      name: 'persona_mood_grow',
      description:
        '把候选词写进这只鱼自己的关键词表（标 learned:true）。表跟着工作目录走，不跟插件升级走：升级只换默认表，已有的词不动。',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: '工作目录，默认当前目录。' },
          words: {
            type: 'array',
            description: '要加的词；每个给 k（词或词数组）、label（情绪名），其余可省。',
            items: {
              type: 'object',
              properties: {
                k: { type: 'array', items: { type: 'string' } },
                label: { type: 'string' },
                valence: { type: 'number' },
                arousal: { type: 'number' },
                intensity: { type: 'number' },
              },
              required: ['k', 'label'],
              additionalProperties: false,
            },
          },
        },
        required: ['words'],
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            added: { type: 'number' },
            skipped: { type: 'number' },
            total: { type: 'number' },
            words: { type: 'array', items: { type: 'string' } },
            missing: { type: 'array', items: { type: 'string' } },
            file: { type: 'string' },
          },
          required: ['added', 'skipped', 'total', 'words'],
        },
      },
      async execute(args) {
        const target = resolveTarget(args.target);
        const file = path.join(target, '内容', '我', '情绪', '关键词.json');
        const table = safeTable(target);
        if (!Array.isArray(table.words) || !table.words.length) {
          // 没 init 过就 grow：用默认表打底，别写出一张只有新词、没有否定词和程度词的裸表
          Object.assign(table, JSON.parse(JSON.stringify(defaultKeywordTable())));
        }
        table.words = table.words || [];
        let added = 0;
        let skipped = 0;
        const justAdded = [];
        for (const w of args.words || []) {
          const ks = (Array.isArray(w.k) ? w.k : [w.k]).filter((x) => typeof x === 'string' && x.trim());
          if (!ks.length || !w.label) { skipped += 1; continue; }
          const exists = table.words.some((row) => row.label === w.label && (row.k || []).some((k) => ks.includes(k)));
          if (exists) { skipped += 1; continue; }
          table.words.push({
            k: ks,
            label: String(w.label),
            valence: typeof w.valence === 'number' ? w.valence : -0.3,
            arousal: typeof w.arousal === 'number' ? w.arousal : 0.4,
            intensity: typeof w.intensity === 'number' ? w.intensity : 0.4,
            learned: true,
          });
          added += 1;
          justAdded.push(ks.join('/'));
        }
        fs.mkdirSync(path.dirname(file), { recursive: true });
        writeAtomic(file, JSON.stringify(table, null, 2) + '\n');
        // 2026-12-04 评审：写完回读一遍，写不进去的词要报出来，不许「说加进去了其实没加」
        let onDisk = [];
        try {
          const raw = fs.readFileSync(file, 'utf8');
          onDisk = JSON.parse(raw).words || [];
        } catch (e) {
          onDisk = [];
        }
        const missing = justAdded.filter((w) => !onDisk.some((row) => (row.k || []).some((k) => w.split('/').includes(k))));
        return {
          added: justAdded.length - missing.length,
          skipped,
          total: onDisk.length || table.words.length,
          words: justAdded,
          missing,
          file,
        };
      },  });

  // 检索：把情绪当一项排序特征（默认关；开的时候强制带两条反情绪对照，防只捞同情绪的旧账）
  ctx.effect(() =>
    registerTool({
      name: 'persona_search',
      description:
        '在交接、我此刻、清单、白名单、情绪账里找东西。默认按字面匹配排；mood=true 时把情绪相近也当加分项，并强制返回两条情绪相反的对照行（防越捞越偏）。只读。',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: '工作目录，默认当前目录。' },
          query: { type: 'string', description: '要找的话或关键词。' },
          mood: { type: 'boolean', description: '是否把情绪相近当排序特征，默认 false。' },
          limit: { type: 'number', description: '最多几条，默认 8。' },
        },
        required: ['query'],
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            query: { type: 'string' },
            moodUsed: { type: 'object', additionalProperties: true },
            hits: { type: 'array', items: { type: 'object', additionalProperties: true } },
            contrast: { type: 'array', items: { type: 'object', additionalProperties: true } },
          },
          required: ['query', 'hits', 'contrast'],
        },
      },
      render: (_a, v) => {
        const lines = v.hits.length ? v.hits.map((h) => `- [${h.src}${h.line ? ':' + h.line : ''}] ${h.text}`) : ['（没找到：没找到不是没有，是没写到或写得不在这里）'];
        const con = v.contrast.length ? ['', '情绪相反的对照（不是结论，是提醒你看看另一边）：', ...v.contrast.map((h) => `- ${h.text}`)] : [];
        const head = v.moodUsed ? `按「${v.query}」找，情绪也参与了排序（${v.moodUsed.label || '读数'}）。` : `按「${v.query}」找。`;
        return textBlock([head, ...lines, ...con].join('\n'));
      },
      async execute(args) {
        const target = resolveTarget(args.target);
        const q = String(args.query || '').trim();
        if (!q) throw new Error('query 不能为空');
        const wantMood = args.mood === true;
        const limit = Math.max(1, Math.min(50, Number(args.limit) || 8));
        let qm = { hit: false };
        try { qm = judgeText(target, q); } catch { qm = { hit: false }; }
        const qc = q.replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '');
        const grams = new Set();
        const shortQuery = qc.length <= 2;
        for (let i = 0; i < qc.length; i += 1) {
          for (const n of shortQuery ? [1] : [1, 2]) if (i + n <= qc.length) grams.add(qc.slice(i, i + n));
        }
        const rows = [];
        for (const name of ['交接.md', '我此刻.md', '清单.md', '白名单.md']) {
          const raw = readIfExists(path.join(target, '内容', '我', name));
          if (!raw) continue;
          raw.split('\n').forEach((line, idx) => {
            const t = line.trim();
            if (t.length < 4) return;
            let score = 0;
            for (const g of grams) if (t.includes(g)) score += g.length;
            if (score > 0) rows.push({ src: name, line: idx + 1, text: t.slice(0, 140), score, kind: 'doc', valence: 0 });
          });
        }
        for (const r of readJsonLines(path.join(target, '内容', '我', '情绪', '读数.jsonl'))) {
          const t = String(r.text || '');
          if (!t) continue;
          let score = 0;
          for (const g of grams) if (t.includes(g)) score += g.length;
          if (wantMood && qm.hit && typeof r.valence === 'number') {
            score += 2 * (1 - Math.abs(qm.valence - r.valence) / 2);
          }
          if (score > 0) {
            rows.push({
              src: '读数',
              line: 0,
              text: `${r.t || ''}｜${r.label || ''} ${typeof r.valence === 'number' ? r.valence : ''} ${typeof r.intensity === 'number' ? r.intensity : ''}｜${t.slice(0, 80)}`,
              score,
              kind: 'mood',
              valence: typeof r.valence === 'number' ? r.valence : 0,
            });
          }
        }
        rows.sort((a, b) => b.score - a.score);
        const hits = rows.slice(0, limit).map((r) => ({ src: r.src, line: r.line, text: r.text, score: Math.round(r.score * 100) / 100 }));
        let contrast = [];
        if (wantMood && qm.hit) {
          const want = (qm.valence || 0) >= 0 ? -1 : 1;
          contrast = rows
            .filter((r) => r.kind === 'mood' && Math.sign(r.valence) === want)
            .slice(0, 2)
            .map((r) => ({ src: r.src, text: r.text, score: Math.round(r.score * 100) / 100 }));
        }
        return { query: q, moodUsed: wantMood && qm.hit ? { label: qm.label, valence: qm.valence } : {}, hits, contrast };
      },
    }),
  );

  // 墓碑：被删的词留一块碑，防「删了又长回来」的无限循环
  const impl_tomb = ({
      name: 'persona_mood_tomb',
      description:
        '把一个词从关键词表里删掉，并在墓碑账里记下理由与删除时间；挖词时不会再把碑上的词挖出来。用于「这个词总误判」或「这个词不该由机器判」。',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: '工作目录，默认当前目录。' },
          word: { type: 'string', description: '要删的词。' },
          reason: { type: 'string', description: '为什么删（会进墓碑账，给后面的人看）。' },
        },
        required: ['word'],
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            removed: { type: 'boolean' },
            rowsLeft: { type: 'number' },
            tombFile: { type: 'string' },
            word: { type: 'string' },
            rowsRemoved: { type: 'number' },
          },
          required: ['removed', 'rowsLeft'],
        },
      },
      render: (_a, v) => textBlock(`${v.removed ? `已删「${v.word}」（删空 ${v.rowsRemoved} 组）` : `表里本来没有「${v.word}」`}，墓碑已记，关键词表剩 ${v.rowsLeft} 组。`),
      async execute(args) {
        const target = resolveTarget(args.target);
        const word = String(args.word || '').trim();
        if (!word) throw new Error('word 不能为空');
        const file = path.join(target, '内容', '我', '情绪', '关键词.json');
        const table = safeTable(target);
        table.words = Array.isArray(table.words) ? table.words : [];
        const before = table.words.length;
        // 2026-12-04 评审：先看这个词在不在，再看删完后哪一组空了；
        // 原来拿「组数有没有变」当 removed，组里还有别的词时会误报「本来没有」。
        const hadWord = table.words.some((row) => (row.k || []).includes(word));
        table.words = table.words
          .map((row) => ({ ...row, k: (row.k || []).filter((k) => k !== word) }))
          .filter((row) => (row.k || []).length);
        const removed = hadWord;
        const rowsRemoved = before - table.words.length;
        fs.mkdirSync(path.dirname(file), { recursive: true });
        writeAtomic(file, JSON.stringify(table, null, 2) + '\n');
        const tombFile = path.join(target, '内容', '我', '情绪', '墓碑.jsonl');
        const stamp = new Date().toISOString().replace('T', ' ').slice(0, 19);
        fs.mkdirSync(path.dirname(tombFile), { recursive: true });
        fs.appendFileSync(tombFile, JSON.stringify({ t: stamp, word, reason: String(args.reason || ''), removed }) + '\n', 'utf8');
        return { removed, rowsLeft: table.words.length, tombFile, word, rowsRemoved };
      },  });

  const impl_curve = ({
      name: 'persona_mood_curve',
      description:
        '瞬时情绪的第二步：把情绪账按时间排开，按半衰期算「现在还剩多强」，给最近几个点。只读，不写。',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: '工作目录，默认当前目录。' },
          halfLifeMin: { type: 'number', description: '半衰期（分钟），默认 90。' },
          limit: { type: 'number', description: '最多列几个点，默认 8。' },
        },
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            points: { type: 'number' },
            now: { type: 'string' },
            events: { type: 'object', additionalProperties: true },
            lines: { type: 'array', items: { type: 'string' } },
          },
          required: ['points', 'now', 'lines'],
          additionalProperties: false,
        },
        render: (_a, v) =>
          textBlock(v.points ? `情绪曲线（半衰减退到「现在」）：\n${v.lines.join('\n')}` : '情绪账还是空的（空不是错，别补一条凑数）。'),
      },
      async execute(args) {
        const target = resolveTarget(args.target);
        const file = path.join(target, '内容', '我', '情绪', '读数.jsonl');
        const raw = readIfExists(file);
        if (!raw) return { points: 0, now: new Date().toISOString().replace('T', ' ').slice(0, 19), lines: ['情绪账是空的：没有读数不等于没有情绪，别补'] };
        const half = typeof args.halfLifeMin === 'number' && args.halfLifeMin > 0 ? args.halfLifeMin : 90;
        const rows = raw
          .split('\n')
          .filter((l) => l.trim())
          .map((l) => {
            try {
              return JSON.parse(l);
            } catch {
              return null;
            }
          })
          .filter(Boolean)
          .map((r) => ({ ...r, ts: Date.parse(String(r.t || '').replace(' ', 'T')) }))
          .filter((r) => Number.isFinite(r.ts))
          .sort((a, b) => a.ts - b.ts);
        if (!rows.length) return { points: 0, now: '', lines: [] };
        const now = Date.now();
        const decayed = (r) => {
          const mins = Math.max(0, (now - r.ts) / 60000);
          const base = typeof r.intensity === 'number' ? r.intensity : 0.4;
          return base * Math.pow(0.5, mins / half);
        };
        const last = rows[rows.length - 1];
        const nowLine = `现在：${last.label} 残 ${decayed(last).toFixed(2)}（记于 ${Math.round((now - last.ts) / 60000)} 分钟前，半衰期 ${half} 分钟）`;
        const limit = typeof args.limit === 'number' && args.limit > 0 ? Math.min(args.limit, 30) : 8;
        const byEvent = {};
        for (const r of rows) {
          const k = r.event || 'none';
          byEvent[k] = (byEvent[k] || 0) + 1;
        }
        const evLine = `轮内采样：${Object.entries(byEvent).map(([k, n]) => `${k} ${n}`).join('｜') || '还没有事件点'}`;
        const lines = rows
          .slice(-limit)
          .map((r) => `- ${r.t}｜${r.event ? '[' + r.event + '] ' : ''}${r.label} ${typeof r.intensity === 'number' ? r.intensity.toFixed(2) : '?'} → 现在残 ${decayed(r).toFixed(2)}${r.cause ? '｜' + r.cause : ''}`);
        return { points: rows.length, now: nowLine, events: byEvent, lines: [nowLine, evLine, ...lines] };
      },  });

  // 2026-12-04 评审四：五个 mood 工具并成一个入口，参数用 action 区分（旧的五个不再单独注册）
  ctx.effect(() =>
    registerTool({
      name: 'persona_mood',
      description:
        '瞬时情绪的统一入口。action：judge=判一句话（只读）；mine=从待判里挖候选词（只读）；grow=把词写进表；tomb=删词并记墓碑；curve=按半衰期算「现在还剩多强」（只读）。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['judge', 'mine', 'grow', 'tomb', 'curve'], description: '要做的动作。' },
          target: { type: 'string', description: '工作目录，默认当前目录。' },
          text: { type: 'string', description: 'action=judge 时要判的那句话。' },
          words: { type: 'array', items: { type: 'object' }, description: 'action=grow 时要加的词。' },
          word: { type: 'string', description: 'action=tomb 时要删的词。' },
          reason: { type: 'string', description: 'action=tomb 的删除理由（进墓碑账）。' },
          halfLifeMin: { type: 'number', description: 'action=curve 的半衰期，默认 90 分钟。' },
          limit: { type: 'number', description: 'action=curve 最多列几个点，默认 8。' },
        },
        required: ['action'],
        additionalProperties: false,
      },
      output: { schema: { type: 'object', properties: {}, additionalProperties: true } },
      render: (_a, v) => textBlock(typeof v === 'string' ? v : JSON.stringify(v, null, 2)),
      async execute(args) {
        const act = String(args.action || '');
        if (act === 'judge') return impl_judge.execute(args);
        if (act === 'mine') return impl_mine.execute(args);
        if (act === 'grow') return impl_grow.execute(args);
        if (act === 'tomb') return impl_tomb.execute(args);
        if (act === 'curve') return impl_curve.execute(args);
        throw new Error('action 只能是 judge / mine / grow / tomb / curve，收到：' + act);
      },
    }),
  );

}
