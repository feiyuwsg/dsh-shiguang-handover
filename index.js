// 人格运行包 · Host 插件（0.9.x）
// 工具面按本机能力裁剪：基础七件常驻（init/handover/check/note/trail/idle/interest），
// 本机已有检索能力时 recall/search/mood/mood_event 不注册，省描述。
// 只读写工作区里的纯文本，不联网、不碰 DSH 自己的配置。

import fs from 'node:fs';
import path from 'node:path';
import * as cp from 'node:child_process';

// 2026-12-13 06:3x：锚要用动态上下文（ctx.systemPrompt.context），必须在 inject 里声明这个服务，
// 否则 ctx.systemPrompt 是取不到的，注册就静默失败、退回每步贴消息、历史里堆一串。
export const inject = ['tools', 'systemPrompt'];

// 情绪账（0.9.0 合并）：做坏了只是这一部分不动，骨架照常
import { installMood } from './mood/index.js'
import { defaultKeywordTable, judgeText } from './mood/keywords.js'
import { writeAtomic as storeWriteAtomic, readIfExists as storeReadIfExists, readJsonLines as storeReadJsonLines, writeIfMissing as _wim } from './mood/store.js'
import { isProtected } from './mood/policy.js'

const NOW_HEADING = '## 现在';

function textBlock(text) {
  return [{ type: 'text', text }];
}

function resolveTarget(target) {
  // 2026-12-04 04:52：省略 target 会解析到「进程 cwd」，那可能是 profile 目录，
  // 交接就写到错的地方（我今晚真写错过一次）。宁可报错，也不许静默写错地方。
  if (!target || !String(target).trim()) {
    throw new Error('没有给 target：请显式传目标目录（例如你的工作区绝对路径）。' +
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
  if (isProtected(abs)) throw new Error('target 落在宿主保护目录（' + abs + '）：这份守卫与 mood/ 共用 mood/paths.js，不各写一份。');
  return abs;
}

// 2026-12-07 B1：读写口统一到数据层 mood/store.js（这里只留别名）
const writeAtomic = storeWriteAtomic
const readIfExists = storeReadIfExists
const readJsonLines = storeReadJsonLines
const writeIfMissing = _wim

// 2026-12-03 加：词表自长用的读写与分词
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
    '内容/我/情绪/读数_插件自动.jsonl': '',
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

const NOW_NOTE = '（摘要），非原话';

function replaceNowBlock(body, lines) {
  const blocks = body.split(/\n(?=## )/);
  let found = false;
  for (let i = 0; i < blocks.length; i += 1) {
    if (blocks[i].startsWith(NOW_HEADING)) {
      blocks[i] = [NOW_HEADING, '', NOW_NOTE, '', ...lines, ''].join('\n');
      found = true;
      break;
    }
  }
  if (!found) {
    // 没有就插在第一个二级标题之前，或文件末尾
    const idx = body.search(/\n## /);
    const head = body.slice(0, idx < 0 ? body.length : idx);
    const tail = idx < 0 ? '' : body.slice(idx);
    return `${head.replace(/\s*$/, '')}\n\n${NOW_HEADING}\n\n${NOW_NOTE}\n\n${lines.join('\n')}\n${tail}`;
  }
  return blocks.join('\n');
}

const SPEECH_REL = path.join('内容', '我', '记忆', '原话.jsonl');
const SPEECH_SKIP = /^(\[SCHEDULE REMINDER|<system-reminder>|Time sampled while preparing|MNEMON RUNTIME MEMORY SNAPSHOT|\[MNEMON\]|\[情绪账)/;

// 2026-12-10 23:49 主人说「原话必须真在长」：他的话一进来就落一行，不靠我自觉去调 persona_note。
/**
 * 2026-12-11：原话自动打域。域是 tags 的第一个值，recall 靠它加减分。
 * 没打域的行，域分永远不加不减——三条病里第一条就等于空转（踩过：六十八条全空）。
 * 只打粗域，判错了也不致命：域只是加减分，不删行。
 */
function guessDomain(text) {
  const s = String(text || '')
  if (/插件|DSH|dsh|注入|STATE|舱|钩子|pre-step|补丁|预设|工具卡/.test(s)) return '插件'
  if (/小说|章节|正文|稿子|人物|段落|写|读|文风|比喻|叙事/.test(s)) return '小说'
  if (/吃|睡|饭|天气|身体|屋里|家里|出门|散步|累/.test(s)) return '生活'
  return '其他'
}

function appendSpeech(session, event) {
  try {
    if (!event || event.type !== 'user/message') return;
    const content = event.data ? event.data.content : null;
    const parts = Array.isArray(content) ? content : typeof content === 'string' ? [{ type: 'text', text: content }] : [];
    const text = parts
      .filter((p) => p && p.type === 'text' && typeof p.text === 'string')
      .map((p) => p.text)
      .join('\n')
      .trim();
    if (!text || SPEECH_SKIP.test(text)) return;
    // 2026-12-11：锚和系统注入不是他说的，别进原话账。
    // 踩过：〖锚·原话截取〗 被当成他的原话存了一行，以后召回会把它当他说的，正是串线的源头。
    if (/[〖⟦]/.test(text) || text.startsWith('[')) return;
    const base = session && session.header && session.header.cwd ? session.header.cwd : process.cwd();
    const file = path.join(base, SPEECH_REL);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // 去重：最后一行正好是同一句就跳过（回放／重复事件）
    try {
      const raw = fs.readFileSync(file, 'utf-8').trimEnd();
      const idx = raw.lastIndexOf('\n');
      const last = idx >= 0 ? raw.slice(idx + 1) : raw;
      if (last) {
        const o = JSON.parse(last);
        if (o && o.text === text) return;
      }
    } catch { }
    const p2 = (n) => String(n).padStart(2, '0');
    const now = new Date(typeof event.time === 'number' ? event.time : Date.now());
    const stamp = `${now.getFullYear()}${p2(now.getMonth() + 1)}${p2(now.getDate())}-${p2(now.getHours())}${p2(now.getMinutes())}`;
    const row = {
      id: `s-${stamp}-${String(Date.now()).slice(-3)}`,
      t: `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())} ${p2(now.getHours())}:${p2(now.getMinutes())}:${p2(now.getSeconds())}`,
      role: 'user',
      text,
      tags: [guessDomain(text)],
      // 2026-12-13 17:3x 串线：原话账是全工作区共享的，不记会话就分不清谁说的。
      sid: String((session && (session.id || (session.header && session.header.id))) || ''),
    };
    fs.appendFileSync(file, JSON.stringify(row) + '\n', 'utf8');
    pushToVault(base, text, now.getTime(), session);
  } catch { }
}

// 2026-12-13 17:4x 文件变动账：只记我亲手改的文件（edit/write 成功），按时间追加；
// 另生成一份「每文件只留最新」的索引。只记录，不做备份。
const CHANGE_LOG = path.join('内容', '我', '状态', '日志', '文件变动.jsonl');
const CHANGE_IDX = path.join('内容', '我', '状态', '日志', '文件变动_最新.md');
function logFileChange(base, file, tool) {
  try {
    const abs = path.isAbsolute(file) ? file : path.join(base, file);
    const rel = path.relative(base, abs).split(path.sep).join('/');
    // 2026-12-13 17:5x 他说「覆盖所有进程和程序，凡是我动了代码的都要记」：
    // 工作区外的（如 ~/.dsh、插件目录）也记，用绝对路径；只有本工具链之外的改法（脚本里写盘）这条钩子看不到。
    const key = !rel || rel.startsWith('..') ? abs.split(path.sep).join('/') : rel;
    if (!key) return;
    const d = new Date();
    const p2 = (n) => String(n).padStart(2, '0');
    const t = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
    const logPath = path.join(base, CHANGE_LOG);
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    // 2026-12-13 17:5x 他要的是「账本身」就按最近改排：同一文件只留一条、按时间倒序。
    // 例：改 A → 改 B → 再改 A，顺序是 A、B。
    let prev = [];
    try {
      prev = fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean)
        .map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean);
    } catch { prev = []; }
    const map = new Map(prev.map((r) => [r.file, r]));
    map.set(rel, { t, file: rel, tool });
    const list = [...map.values()].sort((a, b) => String(b.t).localeCompare(String(a.t)));
    fs.writeFileSync(logPath, list.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
    const body = `# 文件变动（每个文件只留最新一条，按最近改的排最前）\n\n共 ${list.length} 个文件。\n\n`
      + list.map((r) => `- ${r.t}｜${r.file}（${r.tool}）`).join('\n') + '\n';
    fs.writeFileSync(path.join(base, CHANGE_IDX), body, 'utf8');
  } catch { /* 记不上就算了 */ }
}

// 2026-12-11：原话进账后立刻递进舱，毫秒级。
// 为什么交给 Python：舱入库前要按标点切段、丢短段和工具快照段，那套规则在 vault_ingest 里，
// JS 重写一遍必然漂移，哈希对不上就会同一句进两遍。插件只负责递话。
// 红线：任何失败都只写日志，绝不抛错——这里一抛，整个 DSH 起不来。
const PY_REL = ['dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'python', 'python.exe'];
function pushToVault(base, text, t, session) {
  try {
    const py = process.env.DSH_PYTHON || path.join(process.env.USERPROFILE || '', '.dsh', ...PY_REL);
    if (!py || !fs.existsSync(py)) return;
    const script = path.join(base, 'tools', 'speech_to_vault.py');
    if (!fs.existsSync(script)) return;
    const sess = (session && (session.id || (session.header && session.header.id))) || '';
    const child = cp.spawn(py, [script], {
      cwd: base,
      windowsHide: true,
      creationflags: 0x08000000,   // CREATE_NO_WINDOW：不留黑窗
      stdio: ['pipe', 'ignore', 'ignore'],
      detached: true,
    });
    child.on('error', (e) => {
      try {
        fs.appendFileSync(path.join(base, '内容', '我', '状态', '舱写入失败.log'),
          `${new Date().toISOString()} ｜ 拉不起来：${(e && e.message) || e}\n`, 'utf8');
      } catch { }
    });
    try {
      child.stdin.write(JSON.stringify({ t, sess, text }));
      child.stdin.end();
    } catch { }
    if (typeof child.unref === 'function') child.unref();
  } catch { }
}

const TRAIL_REL = path.join('内容', '我', '状态', '快照', '压缩痕迹.jsonl');
const WATCH_RE = /^compaction\//;

function appendTrail(ctx, session, event) {
  // 2026-12-04 评审二：默认不往用户目录里写东西；要开显式设 DSH_PERSONA_TRAIL=1
  // 2026-12-10 21:50 主人要「动不起来的就弄活」：默认开，设 DSH_PERSONA_TRAIL=0 才关。
  if (String(process.env.DSH_PERSONA_TRAIL ?? '1') === '0') return;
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
          const snapFile = path.join(base, '内容', '我', '状态', '快照', '压缩快照.jsonl');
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

// 按需注册（2026-12-07 P1-a）：本机已有 mnemon / tools/find.py 时，
// recall/search/mood/mood_event 的描述每轮白占 1-2 千 token；裸机才注册。
// 启动时判一次并缓存，不每轮探测环境。config.nativeTools = auto|on|off
const NATIVE_TOOLS = new Set(['persona_mood_event', 'persona_recall', 'persona_search', 'persona_mood'])
function decideNativeOff(ctx, config) {
  const mode = String((config && config.nativeTools) || 'auto').toLowerCase()
  if (mode === 'off') return true
  if (mode === 'on') return false
  // auto 的判据：本机能证明「有更强的检索」才关；证不出来也先关（本机是常态），
  // 裸机分发时把 config.nativeTools 写 'on' 即可。
  try { if (ctx && typeof ctx.get === 'function' && ctx.get('mnemon')) return true } catch { }
  try { if (fs.existsSync(path.join(process.cwd(), 'tools', 'find.py'))) return true } catch { }
  return true
}

export function apply(ctx, config) {
  try { installMood(ctx) } catch (err) { console.warn('[dsh-shiguang-handover] 情绪账没装上（骨架照常）：', err?.message ?? err) }
  const nativeOff = decideNativeOff(ctx, config)
  if (nativeOff) console.warn('[dsh-shiguang-handover] 本机有检索：recall/search/mood/mood_event 不注册（省描述）')
  // 工具定义归一：老写法把 render 放在顶层，宿主要求 output { schema, render }。
  // 统一在这里搬进 output，避免每个工具各写一遍。
  const registerTool = (definition) => {
    if (nativeOff && definition && NATIVE_TOOLS.has(definition.name)) return () => { }
    const { render, ...rest } = definition || {};
    const output = rest.output && typeof rest.output === 'object' ? { ...rest.output } : { schema: { type: 'object' } };
    if (typeof output.render !== 'function' && typeof render === 'function') output.render = render;
    if (typeof output.render !== 'function') {
      output.render = (_a, value) => textBlock(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
    }
    return ctx.tools.register({ ...rest, output });
  };

  // 2026-12-12 工具锚：只在工具失败时补一行指路，成功不打扰。
  // 卡在 内容\我\岗位\工具坑.md，按工具名分节；这里只负责把人指过去。
  const TOOL_SECTION = [
    [/^(pwsh|bash|shell|powershell)$/i, 'pwsh（跑命令）'],
    [/^read$/i, '读文件'],
    [/^(write|edit)$/i, '写文件'],
    [/^(dsh_browser_|browser)/i, '浏览器'],
  ]
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    if (!decision || decision.kind !== 'accept') return decision
    // 2026-12-13 17:4x 他要「一本文件变动时间记录」：只记我亲自改的文件（edit/write 成功），
    // 追加到 jsonl（时间序），再按文件取最新覆盖成一份 md；只记录，不做备份。
    try {
      const toolName = String(exec?.name || exec?.tool?.name || '')
      if ((toolName === 'edit' || toolName === 'write') && result?.isError !== true) {
        const args = exec?.arguments || exec?.args || {}
        const fp = String(args.file_path || args.path || '')
        const base = String(
          exec?.agent?.session?.header?.cwd || exec?.agent?.session?.cwd || exec?.session?.header?.cwd || process.cwd(),
        )
        if (fp && base) logFileChange(base, fp, toolName)
      }
    } catch { /* 记账失败不影响工具结果 */ }
    if (decision.value !== undefined) return decision
    try {
      const blocks = decision.content || result?.content || []
      const text = blocks
        .filter((b) => b && b.type === 'text')
        .map((b) => String(b.text || ''))
        .join('\n')
      const failed = result?.isError === true || /\[exit code: [1-9]\d*\]/.test(text)
      if (!failed) return decision
      const name = String(exec?.name || exec?.tool?.name || '')
      let section = '通用'
      for (const [re, sec] of TOOL_SECTION) {
        if (re.test(name)) {
          section = sec
          break
        }
      }
      const hint = {
        type: 'text',
        text: `\n〖工具〗 失败了。看 内容\\我\\岗位\\工具坑.md 的「${section}」→「下一步」，别原样重试。`,
      }
      return { ...decision, content: [...blocks, hint] }
    } catch {
      return decision
    }
  });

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
      ctx.on('session/event', (session, event) => {
        appendTrail(ctx, session, event);
        appendSpeech(session, event);
      });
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
          note: '下一步：先让心跳跑起来（每 30 秒往 状态/心跳.log 写一行那个），再看 persona_check 首屏；然后写清「停在/下一步/前提」三行，做第一件事。',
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
          // 刚装的工作区还没起搏，这不是故障：不升级别，只提示先把心跳跑起来
          out.push('[灰] 心跳：还没有 心跳.log——不是故障，是「每 30 秒写一行」的那个还没跑起来；先让它跑，再回来看这里');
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
        const moodFile = path.join(target, '内容', '我', '情绪', '读数_插件自动.jsonl');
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
          file = path.join(target, '内容', '我', '情绪', '读数_插件自动.jsonl');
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
        const file = path.join(target, '内容', '我', '情绪', '读数_插件自动.jsonl');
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
        '按关键词在记忆舱（原话）和情绪账（读数）里找，返回带 id 与时间的原行，只读不写。可按域过滤、按时效降权、标出已被取代的旧行。',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: '工作目录，默认当前目录。' },
          query: { type: 'string', description: '要找的词或短句。' },
          kind: { type: 'string', description: 'speech / reading / both（默认 both）。' },
          limit: { type: 'number', description: '最多几条（默认 10）。' },
          domain: { type: 'string', description: '域：小说 / 插件 / 生活 / 其他。填了就只把该域排前面，别的域后排但不删。' },
          freshDays: { type: 'number', description: '多少天内的算新鲜，超期的降权（不删）。' },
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
        const domain = (args.domain || '').trim();
        // 默认七天：不传也降权，否则「过期当现在」这条病等于没治；传 0 关掉
        const freshDays = typeof args.freshDays === 'number' ? args.freshDays : 7;
        const files = [];
        if (want !== 'reading') files.push(path.join(target, '内容', '我', '记忆', '原话.jsonl'));
        if (want !== 'speech') {
          // 2026-12-10 23:49：读数分了三份，旧的停在 12-07，新的都写在 _判断 和 _信号 里，三份一起读
          files.push(path.join(target, '内容', '我', '情绪', '读数_插件自动.jsonl'));
          files.push(path.join(target, '内容', '我', '情绪', '读数_插件自动_判断.jsonl'));
          files.push(path.join(target, '内容', '我', '情绪', '读数_插件自动_信号.jsonl'));
        }
        const rows = [];
        for (const f of files) {
          const raw = readIfExists(f);
          if (!raw) continue;
          for (const line of raw.split('\n')) {
            if (!line.trim()) continue;
            if (q && !line.toLowerCase().includes(q)) continue;
            let o = null;
            try { o = JSON.parse(line); } catch { }
            rows.push({ line, o });
          }
        }
        // 2026-12-11 21:42 缺口兜底：原话账只攒了后来这些，旧话在 舱/记忆舱.db 的 seg 表里。
        // 只读补进来，不动任何写路径；查不到就不补，报错也不影响上面那几份。
        try {
          const dbPath = path.join(target, '舱', '记忆舱.db');
          if (q && fs.existsSync(dbPath)) {
            const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
            const db = new DatabaseSync(dbPath, { readOnly: true });
            const rs = db.prepare('select id, t, role, text from seg where text like ? order by t desc limit ?')
              .all('%' + q + '%', limit);
            db.close();
            for (const r of rs) {
              const o = { id: 'seg:' + r.id, t: r.t, role: r.role, text: r.text };
              rows.push({ line: JSON.stringify(o), o });
            }
          }
        } catch { }
        // 同一个事件在 _判断 和 _信号 里各有一行（id 相同），只留先读到的那份
        const seenIds = new Set();
        const uniq = [];
        for (const r of rows) {
          const k = r.o && r.o.id ? String(r.o.id) : r.line;
          if (seenIds.has(k)) continue;
          seenIds.add(k);
          uniq.push(r);
        }
        // 墓碑行（删掉的记录留的痕）不是原话，不进召回
        const alive = uniq.filter((r) => !(r.o && r.o.tomb))
        // 2026-12-10 22:00 主人的三条病：域不分、多版本平权、过期当现在。
        // 这里只降权不删除——历史还是历史，只是不再和现在平权。
        const DOMAINS = ['小说', '插件', '生活', '其他'];
        const replaced = new Set();
        for (const r of alive) {
          const tg = Array.isArray(r.o && r.o.tags) ? r.o.tags : [];
          for (const t of tg) {
            const m = /^取代\s*[:：]\s*(.+)$/.exec(String(t));
            if (m) replaced.add(m[1].trim());
          }
        }
        const now = Date.now();
        const scored = alive.map((r) => {
          const o = r.o || {};
          const tg = Array.isArray(o.tags) ? o.tags : [];
          const dom = tg.map((t) => String(t)).find((t) => DOMAINS.includes(t)) || '';
          const rawT = o.t || o.at || o.when || '';
          // 手标那份的 t 是毫秒数字，插件那两份是字符串时间
          const ts = /^\d+$/.test(String(rawT)) ? Number(rawT) : Date.parse(String(rawT).replace(' ', 'T'));
          const days = Number.isFinite(ts) ? (now - ts) / 86400000 : null;
          let score = 0;
          // 没打域的行不扣分：旧原话大多没标签，扣了等于把历史全压到后面
          if (domain && dom) score += dom === domain ? 10 : -6;
          if (replaced.has(String(o.id || ''))) score -= 5;
          // 2026-12-11 主人定：不再按「七天内外」加减分，纯按时间戳排——越新越前，没有到第七天突然掉下去的跳变
          return { line: r.line, dom, days, ts: Number.isFinite(ts) ? ts : 0, dead: replaced.has(String(o.id || '')), score };
        });
        scored.sort((a, b) => (b.score - a.score) || (b.ts - a.ts));
        const out = scored.slice(0, limit).map((r) => {
          const mark = [];
          if (r.dom) mark.push(r.dom);
          if (r.days !== null && r.days >= 7) mark.push(`${Math.floor(r.days)}天前`);
          if (r.dead) mark.push('已被取代');
          return (mark.length ? `[${mark.join('·')}] ` : '') + r.line;
        });
        return { hits: out.length, lines: out };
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
        for (const r of readJsonLines(path.join(target, '内容', '我', '情绪', '读数_插件自动.jsonl'))) {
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
        for (const r of readJsonLines(path.join(target, '内容', '我', '情绪', '读数_插件自动.jsonl'))) {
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
        const file = path.join(target, '内容', '我', '情绪', '读数_插件自动.jsonl');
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
