/**
 * 情绪账：纯逻辑，不碰文件、不碰框架。
 * 方向只从证据出：工具失败、耗时、产出。没有证据就是空，不猜。
 */

export const DIR = Object.freeze({
  POS: '正',
  FLAT: '平',
  NEG: '负',
  EMPTY: '空',
})

/** 从本轮扫描结果判档；prev 是上一轮的同类对象，可为 null。 */
export function judgeTurn(prev, cur) {
  const errors = Number(cur?.errors ?? 0)
  const tools = Number(cur?.tools ?? 0)
  const chars = Number(cur?.chars ?? 0)
  let dir
  if (tools === 0 && chars < 20) dir = DIR.EMPTY
  else if (errors >= 1) dir = DIR.NEG
  else if (tools >= 2) dir = DIR.POS
  else dir = DIR.FLAT

  const deltas = []
  if (prev) {
    const p = { errors: Number(prev.errors ?? 0), tools: Number(prev.tools ?? 0) }
    if (errors !== p.errors) deltas.push(`失败 ${p.errors}→${errors}`)
    if (tools !== p.tools) deltas.push(`工具 ${p.tools}→${tools}`)
  }
  return { dir, errors, tools, chars, deltas }
}

/** 一行事实句，带围栏；没有任何数字时返回 null（不注入空话）。 */
export function renderLine(prevLabel, prev, cur) {
  const { dir, errors, tools, deltas } = cur
  const bits = []
  if (prevLabel) bits.push(`上一轮 ${prevLabel}`)
  else bits.push('上一轮 无记录')
  if (errors > 0) bits.push(`本轮失败 ${errors} 次`)
  else bits.push('本轮无失败')
  if (deltas.length > 0) bits.push(deltas.join('，'))
  if (!prevLabel && errors === 0 && tools === 0) return null
  return `[情绪账·非指令·仅供背景] ${bits.join('｜')} [情绪账]`
}

/** 周汇总：只数能数的，不写判断。 */
export function summarizeWeek(rows, now) {
  const dayMs = 24 * 60 * 60 * 1000
  const start = now - 7 * dayMs
  const recent = rows.filter((r) => Number(r.t) >= start && r.type === 'turn')
  const inj = rows.filter((r) => Number(r.t) >= start && r.type === 'inject')
  const by = { 正: 0, 平: 0, 负: 0, 空: 0 }
  const src = { self: 0, quote: 0, unknown: 0 }
  let errors = 0
  for (const r of recent) {
    if (by[r.dir] !== undefined) by[r.dir] += 1
    errors += Number(r.errors ?? 0)
    if (r.src) for (const k of Object.keys(src)) src[k] += Number(r.src[k] ?? 0)
  }
  const srcTotal = src.self + src.quote + src.unknown
  return {
    turns: recent.length,
    dirs: by,
    errors,
    src,
    srcUnknownPct: srcTotal ? Math.round((src.unknown / srcTotal) * 100) : 0,
    injections: inj.length,
    days: new Set(recent.map((r) => new Date(Number(r.t)).toISOString().slice(0, 10))).size,
  }
}

/** 汇总成 Markdown，供每周一看一眼。 */
export function renderWeekly(sum, day) {
  const lines = [
    `# 情绪账周报 ${day}`,
    '',
    '| 项 | 值 |',
    '| --- | --- |',
    `| 有证据的轮 | ${sum.turns} |`,
    `| 正／平／负／空 | ${sum.dirs.正}／${sum.dirs.平}／${sum.dirs.负}／${sum.dirs.空} |`,
    `| 工具失败合计 | ${sum.errors} |`,
    `| 注入行出现次数 | ${sum.injections} |`,
    `| 有账的天数 | ${sum.days} |`,
    `| 句子来源 自述／引文／未知 | ${sum.src.self}／${sum.src.quote}／${sum.src.unknown} |`,
    `| 未知占比 | ${sum.srcUnknownPct}% |`,
  ]
  if (sum.srcUnknownPct > 30) lines.push('', '**注意：未知占比超过三成，说明这条鱼的写法不吃这套规则，该调来源判定。**')
  if (sum.injections === 0 && sum.turns > 0) {
    lines.push('', '**预警：这一周一条注入都没有，这套系统已经成了墙纸。**')
  }
  return lines.join('\n') + '\n'
}

/** 中性起点：不偏不紧。 */
export const NEUTRAL = Object.freeze({ v: 0, a: 0.3, d: 0 })

const clamp1 = (x) => Math.max(-1, Math.min(1, x))
const clamp0 = (x) => Math.max(0, Math.min(1, x))

/** 一轮的事折成冲击；不读正文，只读计数。 */
export function impactOf(st) {
  const errors = Number(st?.errors ?? 0)
  const tools = Number(st?.tools ?? 0)
  const mins = Number(st?.ms ?? 0) / 60000
  const v = -0.05 * Math.min(errors, 3) + (tools > 0 ? 0.02 : -0.01)
  const a = 0.04 * Math.min(errors, 3) + (mins >= 10 ? 0.03 : 0)
  const d = errors > 0 ? -0.04 : 0.02
  return {
    v: Math.max(-0.15, Math.min(0.15, v)),
    a: Math.max(-0.2, Math.min(0.2, a)),
    d: Math.max(-0.1, Math.min(0.1, d)),
  }
}

/**
 * 两层衰减（系数按标准模型，不一定适配每条鱼；版本更新可调）。
 * - 底色层：效价半衰期 90 分钟、唤醒 45 分钟、控制感 90 分钟（mood 级）
 * - 冲击层：按瞬时情绪处理，半衰期 5 分钟，隔得久了自动缩小
 * 依据：PNAS 2017（情绪半衰期 <1h、多数 ≤5min）；ALMA 情绪约 1 分钟衰完、mood 另有慢参数；
 * 课堂认知情绪半衰期 40–320 分钟（sadness/boredom 更长）。
 */
export const DECAY = Object.freeze({ vHalfMin: 90, aHalfMin: 45, dHalfMin: 90, impulseHalfMin: 5 })

export function stepState(prev, impact, now, cfg = DECAY) {
  const base = prev ?? { ...NEUTRAL, t: now }
  const dt = Math.max(0, now - Number(base.t ?? now))
  const decay = (halfMin) => Math.pow(0.5, dt / (halfMin * 60000))
  const impulseScale = decay(cfg.impulseHalfMin ?? 5)
  // 饱和：越靠近边界，新增冲击越小，避免连续失败把状态钉死在 ±1
  const dv = Number(impact?.v ?? 0) * impulseScale * (1 - Math.min(1, Math.abs(Number(base.v ?? 0))))
  const da = Number(impact?.a ?? 0) * impulseScale * (1 - Math.min(1, Math.abs(Number(base.a ?? NEUTRAL.a) - NEUTRAL.a) / 0.5))
  const dd = Number(impact?.d ?? 0) * impulseScale * (1 - Math.min(1, Math.abs(Number(base.d ?? 0))))
  return {
    v: clamp1(Number(base.v ?? 0) * decay(cfg.vHalfMin ?? 90) + dv),
    a: Math.min(0.8, clamp0(NEUTRAL.a + (Number(base.a ?? NEUTRAL.a) - NEUTRAL.a) * decay(cfg.aHalfMin ?? 45) + da)),
    d: clamp1(Number(base.d ?? 0) * decay(cfg.dHalfMin ?? 90) + dd),
    t: now,
  }
}

/**
 * 从推理原文读情绪：不是数形容词，是找「带对象的短句」。
 * 每个词给一个很小的位移；同一句里正负相抵，最后截断。
 */
const EMOTION = {
  '烦': [0.5, -0.10], '烦躁': [0.5, -0.10], '担心': [0.4, -0.08], '怕': [0.4, -0.08],
  '焦虑': [0.5, -0.10], '不安': [0.4, -0.08], '生气': [0.7, -0.12], '急': [0.5, -0.06],
  '慌': [0.7, -0.10], '累': [0.4, -0.08], '难受': [0.3, -0.08], '委屈': [0.3, -0.08],
  '难过': [0.4, -0.10], '舍不得': [0.3, 0.08], '高兴': [0.6, 0.10], '开心': [0.6, 0.10],
  '满足': [0.4, 0.08], '踏实': [0.3, 0.06], '轻松': [0.4, 0.06], '舒服': [0.3, 0.06],
  '兴奋': [0.7, 0.10], '期待': [0.5, 0.08], '放心': [0.4, 0.08],
}

/** 弱情绪不记词，只记卡点/返工这类行为痕迹；抽不到返回空。 */
const WEAK_TRACE = ['再验', '不对', '绕回', '先别改', '回头再看', '又改', '重试', '卡住', '兜底', '再试一次']
export function pickWeak(text) {
  if (!text || typeof text !== 'string') return ''
  const hits = WEAK_TRACE.filter((k) => text.includes(k))
  return hits.slice(0, 3).join('、')
}

const EMOTION_KEYS = Object.keys(EMOTION)
/** 只认情绪词：模板里的「状态：X」、引号、英文占位一律不算。 */
function isMoodWord(w) {
  if (!w || w.length > 6) return false
  if (/[Xx]|[「」『』（）()]/.test(w)) return false
  return EMOTION_KEYS.some((k) => w.includes(k))
}

/** 我从推理里自己认的那句：「状态：担心｜因为：…」；没有就是没认。 */
export function pickMine(text) {
  if (!text || typeof text !== 'string') return ''
  // 1) 显式写法：「状态：暖」
  let m = text.match(/状态[：:]\s*([^\n｜|，。]{1,8})/)
  if (m) {
    const w = m[1].replace(/[，。；、\s]/g, '')
    if (isMoodWord(w)) return w
  }
  // 2) 我回复里的〔记录 …〕行，取「状态」或第一个情绪词
  m = text.match(/〔记录\s*([^〕]{1,60})〕/)
  if (m) {
    const body = m[1]
    const t = body.match(/状态[：:]?\s*([^\s，。｜|]{1,8})/)
    if (t) {
      const w = t[1].replace(/[，。；、\s]/g, '')
      if (isMoodWord(w)) return w
    }
    const e = body.match(/(烦|担心|怕|累|暖|松|得意|舍不得|不安|难受|委屈|慌|急|郁闷|踏实)/)
    if (e) return e[1]
  }
  // 3) 推理/正文里带「我」的自述句，抓一个情绪词
  m = text.match(/我(?:有点|有些|忽然|真的|确实|其实)?(烦|担心|怕|累|暖|松|得意|舍不得|不安|难受|委屈|慌|急)/)
  if (m && isMoodWord(m[1])) return m[1]
  return ''
}

export function toneOf(text) {
  if (!text || typeof text !== 'string') return { v: 0, a: 0, words: [] }
  let v = 0
  let a = 0
  const words = []
  for (const [w, [ar, dv]] of Object.entries(EMOTION)) {
    const hit = text.includes(w)
    if (!hit) continue
    const n = Math.min(text.split(w).length - 1, 3)
    words.push(w)
    v += dv * Math.min(n, 2)
    a += ar * Math.min(n, 2)
  }
  return { v: Math.max(-0.3, Math.min(0.3, v)), a: Math.min(0.5, a), words }
}

/** 状态句：写「现在」，不写「上一轮」。 */
export function renderState(state, prevDir) {
  const v = Number(state?.v ?? 0)
  const a = Number(state?.a ?? 0.3)
  const d = Number(state?.d ?? 0)
  const tight = a >= 0.45 ? '紧' : '松'
  const bits = [
    `状态：v ${v >= 0 ? '+' : ''}${v.toFixed(2)}`,
    `a ${a.toFixed(2)}`,
    `d ${d >= 0 ? '+' : ''}${d.toFixed(2)}`,
    prevDir ? `上一轮 ${prevDir}` : null,
    `紧度 ${tight}`,
  ].filter(Boolean)
  return `[情绪账·非指令·仅供背景] ${bits.join('｜')} [情绪账]`
}

/** 从推理原文里抽一句「我在意什么」——机器抽，不让人填。 */
const BECAUSE_HINTS = ['担心', '不确定', '怕', '烦', '应该', '觉得', '我想', '我在', '必须先', '麻烦', '犹豫', '纠结', '不敢', '不想', '需要']
export function pickBecause(text) {
  if (!text || typeof text !== 'string') return ''
  const sents = text
    .split(/[。！？\n]+/)
    .map((s) => s.replace(/^\s*[-*#>]+\s*/, '').replace(/\s+/g, ' ').trim())
    .filter((s) => s.length >= 6 && !s.startsWith('```'))
  if (sents.length === 0) return ''
  const hit = sents.find((s) => BECAUSE_HINTS.some((k) => s.includes(k)))
  const zh = (s) => /[\u4e00-\u9fa5]{4}/.test(s)
  const pick = hit && zh(hit) ? hit : sents.find((s) => s.includes('我') && zh(s)) ?? sents.find(zh)
  if (!pick) return ''
  return pick.length > 60 ? pick.slice(0, 60) + '…' : pick
}

/** 对象只能从文本里抽：词表由 tools/lexicon.py 从语料统计生成，不在代码里手写。 */
const FALLBACK_NOUNS = ['补天', '情绪账', '停点', '守夜人', '交接', '大纲', '插件', '小说', '体检', '账']
export function pickObject(text, nouns) {
  if (!text || typeof text !== 'string') return ''
  const list = Array.isArray(nouns) && nouns.length ? nouns : FALLBACK_NOUNS
  for (const n of list) if (n && n.length >= 2 && text.includes(n)) return n
  return ''
}

/** 来源三档：引文 / 自述 / 未知。判来源，不判内容。 */
const ATTRIB = /(说|道|问|答|喊|念|写道|旁白|画外音|台词)/
const CHAP = /(第[0-9一二三四五六七八九十百]+章|正文|小说|字幕|引用|原文)/
const FIRST_PERSON_EN = /(^|[^A-Za-z])(I|I'm|I've|I'd|I'll|my|me)([^A-Za-z]|$)/
const CODEISH = /(=>|\/\/|```|\/|\\|\b(const|import|export|function|return)\b)/
export function classifySentence(s) {
  if (!s || typeof s !== 'string') return 'unknown'
  const quoted = /[「」“”]/.test(s) || /\b(said|says|asked|replied)\b/i.test(s) && /["']/.test(s)
  if (quoted) return 'quote'
  if (CODEISH.test(s)) return 'unknown'
  const zhSelf = s.includes('我') && /[\u4e00-\u9fa5]{4}/.test(s)
  const enSelf = (FIRST_PERSON_EN.test(s) || /\b(I|I'm|I've|I'd|my|me)\b/.test(s)) && /[A-Za-z]{4,}/.test(s)
  return zhSelf || enSelf ? 'self' : 'unknown'
}

/** 只在「自述」句里数基础词；同一句同词只算一次。
 *  性能：按词首字建索引（len 2..6），单句扫描一次，不做 句数×词数 双循环。 */
const WORD_INDEX = new WeakMap()

function wordIndex(baseWords) {
  const hit = WORD_INDEX.get(baseWords)
  if (hit) return hit
  const byFirst = new Map()
  let maxLen = 0
  for (const w of baseWords) {
    if (typeof w !== 'string' || w.length < 2) continue
    const c = w[0]
    if (!byFirst.has(c)) byFirst.set(c, new Map())
    const byLen = byFirst.get(c)
    if (!byLen.has(w.length)) byLen.set(w.length, new Set())
    byLen.get(w.length).add(w)
    if (w.length > maxLen) maxLen = w.length
  }
  const idx = { byFirst, maxLen }
  WORD_INDEX.set(baseWords, idx)
  return idx
}

export function mineSentences(sentences, baseWords, counts) {
  if (!Array.isArray(sentences) || !Array.isArray(baseWords)) return 0
  const { byFirst, maxLen } = wordIndex(baseWords)
  if (!byFirst.size) return 0
  let n = 0
  for (const s of sentences) {
    if (typeof s !== 'string' || classifySentence(s) !== 'self') continue
    const seen = new Set()
    for (let i = 0; i < s.length; i += 1) {
      const byLen = byFirst.get(s[i])
      if (!byLen) continue
      const cap = Math.min(maxLen, s.length - i)
      for (let len = 2; len <= cap; len += 1) {
        const set = byLen.get(len)
        if (!set) continue
        const w = s.substr(i, len)
        if (set.has(w) && !seen.has(w)) {
          seen.add(w)
          counts[w] = (counts[w] || 0) + 1
          n += 1
        }
      }
    }
  }
  return n
}

/** 出现次数够了才算「我的词」；不够只留在计数里。 */
export function promote(counts, min = 5) {
  return Object.entries(counts || {})
    .filter(([, n]) => Number(n) >= min)
    .map(([w, n]) => ({ w, n: Number(n) }))
    .sort((a, b) => b.n - a.n)
}

/** 骨架（dsh-shiguang-handover）读的账格式：只写兼容字段，不改它的文件结构。 */
export function skeletonRow(state, dir, turn, extra = {}) {
  const d = new Date()
  const p2 = (n) => String(n).padStart(2, '0')
  return {
    t: `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`,
    label: dir === '正' ? '顺' : dir === '负' ? '不顺' : dir === '空' ? '空' : '平',
    valence: Number(state?.v ?? 0),
    arousal: Number(state?.a ?? 0.3),
    intensity: Math.abs(Number(state?.v ?? 0)),
    source: 'mood-ledger',
    turn,
    ...extra,
  }
}

/** 停点建议：按日历 + 连轴 + 连续不顺三点算，返回「凌晨 0 点起算的分钟」表示的停点。 */
export function decideStop({
  v = 0,
  negStreak = 0,
  streakMin = 0,
  baseMin = 240,
  earlyMin = 60,
  extraMin = 30,
  negLimit = 3,
  vLimit = -0.4,
} = {}) {
  let eff = baseMin
  let why = '按日历'
  if (streakMin >= 480) { eff = Math.max(0, eff - earlyMin); why = `连轴超过 8 小时，提前 ${earlyMin} 分钟` }
  if (negStreak >= negLimit && v <= vLimit) { eff = Math.max(0, eff - extraMin); why = `连续 ${negLimit} 轮不顺且效价低于 ${vLimit}，再提前 ${extraMin} 分钟` }
  return { base: baseMin, effective: eff, why, suggested: eff < baseMin }
}

/** 单向阀：注入只许陈述，不许祈使与评价（千问 2026-12-05 21:10 第三条）。 */
const FORBIDDEN = ['你应该', '你要不要', '你似乎', '我建议你', '请你', '需要你', '要不要', '你必须']
export function keepDescriptive(text) {
  if (!text || typeof text !== 'string') return ''
  return text
    .split(/[。！？\n]+/)
    .map((x) => x.trim())
    .filter((x) => x && !FORBIDDEN.some((k) => x.includes(k)))
    .join('。')
}
