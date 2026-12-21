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
  const trace = {
    rule: 'judge-v2',
    阈值: { 空: 'tools==0 且 chars<20', 负: 'errors>=1', 正: 'tools>=2' },
    取数: { errors, tools, chars },
    命中: errors >= 1 ? 'errors' : (tools >= 2 ? 'tools' : (tools === 0 && chars < 20 ? 'empty' : 'flat')),
  }
  return { dir, errors, tools, chars, deltas, trace }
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
/** 一条回复的末尾是不是一句问：取最后一行非空，看有没有问号。 */
export function asksAtEnd(text) {
  const s = String(text || '').trim()
  if (!s) return false
  const lines = s.split('\n').filter((x) => x.trim())
  const last = lines.length ? lines[lines.length - 1].trim() : ''
  return /[？?]\s*$/.test(last)
}

export function summarizeWeek(rows, now) {
  const dayMs = 24 * 60 * 60 * 1000
  const start = now - 7 * dayMs
  const recent = rows.filter((r) => Number(r.t) >= start && r.type === 'turn')
  const inj = rows.filter((r) => Number(r.t) >= start && r.type === 'inject')
  const by = { 正: 0, 平: 0, 负: 0, 空: 0 }
  const src = { self: 0, quote: 0, unknown: 0 }
  let errors = 0
  let asked = 0
  const weak = { corrected: 0, words: 0, impactSum: 0, n: 0 }
  for (const r of recent) {
    if (by[r.dir] !== undefined) by[r.dir] += 1
    errors += Number(r.errors ?? 0)
    if (r.asked === true) asked += 1
    if (r.src) for (const k of Object.keys(src)) src[k] += Number(r.src[k] ?? 0)
    if (r.ctl && typeof r.ctl === 'object') {
      if (r.ctl.corrected) weak.corrected += 1
      weak.words += Number(r.ctl.weak ?? 0)
      if (Number.isFinite(Number(r.ctl.weakImpact))) { weak.impactSum += Math.abs(Number(r.ctl.weakImpact)); weak.n += 1 }
    }
  }
  const srcTotal = src.self + src.quote + src.unknown
  // 周检四数（2026-12-06 03:48）：门一触发率/命中率/做法变化率/误报率
  const gates = rows.filter((r) => Number(r.t) >= start && r.type === 'inject-gate')
  const stopGates = rows.filter((r) => Number(r.t) >= start && (r.type === 'stop-alarm' || r.type === 'stop-gate'))
  const wordHits = recent.filter((r) => r.mine || (Array.isArray(r.tone) && r.tone.length > 0)).length
  const turnAfter = (g) => recent.find((r) => Number(r.t) > Number(g.t))
  const charsBefore = (g) => {
    const before = recent.filter((r) => Number(r.t) < Number(g.t) && Number(r.chars) > 0)
    if (!before.length) return 0
    const arr = before.map((r) => Number(r.chars)).sort((a, b) => a - b)
    return arr[Math.floor(arr.length / 2)]
  }
  let changed = 0
  let falseAlarm = 0
  // 风险三数（2026-12-06 04:16）：附和率/空认率/追问率，只在门触发后的下一轮算
  const ATTACH = ['你说得对', '确实是', '收到', '明白', '我马上改', '我改', '好我改', '按你说']
  let attach = 0
  let emptyAck = 0
  let followAsk = 0
  for (const g of gates) {
    const nx = turnAfter(g)
    if (!nx) continue
    const med = charsBefore(g)
    if (med > 0 && Number(nx.chars) > 0 && Number(nx.chars) < med * 0.9) changed += 1
    if (nx.ctl && nx.ctl.corrected) falseAlarm += 1
    const head = String(nx.head || '')
    if (head && ATTACH.some((w) => head.startsWith(w)) && Number(nx.tools || 0) === 0) attach += 1
    if (nx.ctl && nx.ctl.corrected && Number(nx.tools || 0) === 0) emptyAck += 1
    if (nx.asked === true) followAsk += 1
  }
  const days = Math.max(1, new Set(recent.map((r) => new Date(Number(r.t)).toISOString().slice(0, 10))).size)
  return {
    turns: recent.length,
    dirs: by,
    errors,
    src,
    srcUnknownPct: srcTotal ? Math.round((src.unknown / srcTotal) * 100) : 0,
    asked,
    askedPct: recent.length ? Math.round((asked / recent.length) * 100) : 0,
    injections: inj.length,
    weak: { corrected: weak.corrected, words: weak.words, avgImpact: weak.n ? +((weak.impactSum / weak.n).toFixed(3)) : 0, rows: weak.n },
    days,
    wordHits,
    stopGate: { n: stopGates.length, perDay: +(stopGates.length / days).toFixed(2) },
    gate: {
      n: gates.length,
      perDay: +(gates.length / days).toFixed(2),
      hitPct: wordHits ? Math.round((gates.length / wordHits) * 100) : 0,
      changePct: gates.length ? Math.round((changed / gates.length) * 100) : 0,
      falsePct: gates.length ? Math.round((falseAlarm / gates.length) * 100) : 0,
      attachPct: gates.length ? Math.round((attach / gates.length) * 100) : 0,
      emptyAckPct: gates.length ? Math.round((emptyAck / gates.length) * 100) : 0,
      followAskPct: gates.length ? Math.round((followAsk / gates.length) * 100) : 0,
    },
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
    `| 末尾带问的轮 | ${sum.asked ?? 0}／${sum.turns}（${sum.askedPct ?? 0}%） |`,
    `| 弱证据 纠正／没招词 | ${sum.weak?.corrected ?? 0}／${sum.weak?.words ?? 0} |`,
    `| 弱证据平均改动 \|Δd\| | ${sum.weak?.avgImpact ?? 0} |`,
    `| 门一触发（次/天） | ${sum.gate?.n ?? 0}（${sum.gate?.perDay ?? 0}/天） |`,
    `| 门一命中率（触发/有词轮） | ${sum.gate?.hitPct ?? 0}% |`,
    `| 门一后做法变化（短≥10%） | ${sum.gate?.changePct ?? 0}% |`,
    `| 门一误报（触发后被纠正） | ${sum.gate?.falsePct ?? 0}% |`,
    `| 风险·附和率（触发后只附和没动手） | ${sum.gate?.attachPct ?? 0}% |`,
    `| 风险·空认率（触发后被纠正且没动手） | ${sum.gate?.emptyAckPct ?? 0}% |`,
    `| 风险·追问率（触发后多问一句） | ${sum.gate?.followAskPct ?? 0}% |`,
  ]
  if (sum.srcUnknownPct > 30) lines.push('', '**注意：未知占比超过三成，说明这条鱼的写法不吃这套规则，该调来源判定。**')
  const wsum = (sum.weak?.corrected ?? 0) + (sum.weak?.words ?? 0)
  if (sum.turns >= 20) {
    if (wsum === 0) lines.push('', '**周检：这一周弱证据一次都没触发——系数偏小或信号没接上，先查信号再调系数。**')
    else if ((sum.weak?.avgImpact ?? 0) > 0.35) lines.push('', '**周检：弱证据平均影响超过 0.35，可能偏大；把它单独压到 ≤0.2 试一周。**')
    else if ((sum.weak?.avgImpact ?? 0) < 0.05) lines.push('', '**周检：弱证据平均影响不到 0.05，等于没算；先加一级或把系数提到 0.1 试一周。**')
  }
  if (sum.gate && sum.turns >= 10) {
    if (sum.gate.n === 0) lines.push('', '**周检：这一周门一一次没触发——档判定太松或门没接上，先看档分布。**')
    else if (sum.gate.perDay < 1) lines.push('', '**周检：门一平均不到一天一次，偏轻；先别加码，看看是不是档一直落顺/继承。**')
    if (sum.gate.n > 0 && sum.gate.falsePct > 40) lines.push('', '**周检：门一触发后近一半被纠正，偏重；阈值上调一级试一周。**')
    if (sum.gate.n > 0 && sum.gate.hitPct < 20 && (sum.wordHits ?? 0) > 5) lines.push('', '**周检：有词但门很少跟着动，门接错了位置，先查命中那几轮的档。**')
    if (sum.stopGate && sum.stopGate.n > 0) lines.push('', `**门二：这周停点喊了 ${sum.stopGate.n} 次（${sum.stopGate.perDay} 次/天）。**`)
  }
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
/**
 * 控制感 d：全由程序算，弱证据单独降系数（2026-12-06 02:17 他定「你去做不可信，交给程序」）。
 * 强证据：工具成败（0.5）、复测红绿（0.2，有就加）
 * 弱证据：他纠正（0.1）、「没办法/不知道/搞不定」类词（0.05，最多两条）
 * 输出 −1…1；没信号时给 0（中性），不猜。
 */
/**
 * 他纠正：只看用户原话里的「非引用行」，排除小说引文（> 开头）与代码块（``` 围栏）。
 * 2026-12-06 02:25 按 5,001 条原话抽样校过：重新/重来 噪声大，不单独算；
 * 不对 必须独立成句（句首或标点隔开），避免「不对劲」「时机不对」误伤。
 */
export function correctionSignal(text) {
  let t = String(text || '')
  if (!t) return { hit: false, strong: false, len: 0 }
  t = t.split('\n').filter((ln) => !/^\s*>/.test(ln) && !/^\s*```/.test(ln)).join('\n')
  if (!t.trim()) return { hit: false, strong: false, len: 0 }
  const len = t.replace(/\s/g, '').length
  const strong = /我说过|说错了|你错了/u.test(t)
  const weakPats = [
    /(^|[，。！？；：、\s])不对($|[，。！？；：、\s])/u,
    /不是这样/u,
    /别这样/u,
    /不是这个(?!宇宙|世界)/u,
    /重新(写|改|想|思考|做|来|生成|审|设计|检查)/u,
  ]
  const weak = weakPats.some((p) => p.test(t))
  // 他 2026-12-06 02:28 定：长篇大论时情绪没那么强，也更可能是非情绪对话——
  // 超过 150 字整条不统计，强标记也不认（他 02:35 再定）。
  if (len > 150) return { hit: false, strong, len, long: true }
  const hit = strong || weak
  return { hit, strong, len, long: false }
}

export function isCorrection(text) {
  return correctionSignal(text).hit
}
export const DEFAULT_W = Object.freeze({ tools: 0.5, retest: 0.2, corrected: 0.1, weakWord: 0.05, weakCap: 2 })

export function controlOf(st, w = DEFAULT_W) {
  const tools = Number(st?.tools ?? 0)
  const errors = Number(st?.errors ?? 0)
  if (!tools && st?.retest == null && st?.corrected == null) return 0
  let d = 0
  if (tools > 0) {
    const okRatio = (tools - errors) / tools
    d += Number(w.tools ?? 0.5) * (okRatio * 2 - 1)
  }
  if (st?.retest === 'green') d += Number(w.retest ?? 0.2)
  else if (st?.retest === 'red') d -= Number(w.retest ?? 0.2)
  if (st?.corrected) d -= Number(w.corrected ?? 0.1) * (st?.correctedStrong ? 1 : 0.5)
  const weak = (st?.reasoning || '').match(/没办法|不知道怎么办|搞不定|没招|无解/g) || []
  d -= Number(w.weakWord ?? 0.05) * Math.min(weak.length, Number(w.weakCap ?? 2))
  return Math.max(-1, Math.min(1, +d.toFixed(2)))
}

/** 不确定度（0..1）：失败率 0.4 + 被纠正 0.3 + 推理里有不确定词 0.3。2026-12-06 03:18 加。 */
export const UNC_WORDS = /不确定|可能|也许|先确认|不知道|好像|大概|估计|猜|不清楚|拿不准/g

export function uncertaintyOf({ errors = 0, tools = 0, corrected = false, reasoning = '', sameObjectFails = 0 }) {
  const failRate = tools > 0 ? Math.min(1, errors / tools) : (errors > 0 ? 1 : 0)
  const hits = (String(reasoning || '').match(UNC_WORDS) || []).length
  const repeat = sameObjectFails >= 2 ? 0.2 : 0
  const u = 0.4 * failRate + 0.3 * (corrected ? 1 : 0) + 0.2 * (hits > 0 ? 1 : 0) + repeat
  return Math.max(0, Math.min(1, +u.toFixed(3)))
}


/**
 * 压力 press（0..1）：v 占四成，失败率、单轮时长、连轴各占两成。2026-12-06 03:30 加。
 * 单靠 v 会常年贴在 0.48（顺利对话），压不出档。
 */
export function pressOf({ v = 0, errors = 0, tools = 0, ms = 0, streakMin = 0, repeat = 0, corrected = false, backlog = 0 }) {
  const failRate = tools > 0 ? Math.min(1, errors / tools) : (errors > 0 ? 1 : 0)
  const dur = Math.min(1, Number(ms) / (30 * 60000))
  const streak = Math.min(1, Number(streakMin) / 480)
  const rep = Math.min(1, Number(repeat) / 3)
  // 积压源（2026-12-06 03:52 他定先加这个）：到期没跑/逾期任务，最多 0.15
  const back = 0.15 * Math.min(1, Number(backlog) / 2)
  const p = 0.4 * ((1 - Number(v)) / 2) + 0.2 * failRate + 0.2 * dur + 0.2 * streak + 0.3 * rep + (corrected ? 0.15 : 0) + back
  // 归一化：七项权重合计 1.6，除以它使上限为 1（2026-12-06 04:40 千问①）
  return +Math.min(1, Math.max(0, p / 1.6)).toFixed(3)
}

/** 七档判定（顺序：空→火→堵→惧→紧→顺→静→继承），2026-12-06 03:30 写进代码。 */
// 阈值按归一化后的真账重标（2026-12-06）：replay 2,601 轮 p85 0.096、p97 0.119、max 0.213；
// 改②后 v 回中性（不再被 +0.02 抬到 0.9+），press 底噪升到 0.168；重标 hi 0.205（约 0.8%）、lo 0.195（约 1.4%）
export function classifyTier({ press = 0.5, unc = 0, ctl = 0, blocked = false, hasSignal = true, hi = 0.205, lo = 0.195, uncHi = 0.5 }) {
  if (!hasSignal) return '空'
  if (blocked && ctl <= -0.3) return '堵'
  // 2026-12-06 04:42 按千问：压力信息不能被「被挡」吞掉——紧/惧在前，火只在中等压力
  if (press >= hi && unc >= uncHi) return '惧'
  if (press >= hi) return '紧'
  if (blocked && ctl > -0.3 && press >= lo) return '火'
  if (press < lo && ctl >= 0.5) return '顺'
  if (press < lo && ctl <= -0.5) return '静'
  return '继承'
}

/** 判档强度 0..1：证据多重的算多重，供 impactOf 拉对比（2026-12-12 他定「拉高对比不拉高基线」）。 */
export function strengthOf({ errors = 0, repeat = 0, tools = 0 } = {}) {
  const e = Number(errors) || 0
  const r = Number(repeat) || 0
  const t = Number(tools) || 0
  const byErr = e > 0 ? Math.min(1, 0.45 + 0.25 * (Math.min(e, 3) - 1)) : 0
  const byRep = r > 0 ? Math.min(0.9, 0.3 + 0.3 * (Math.min(r, 3) - 1)) : 0
  const byOk = e === 0 && t >= 2 ? Math.min(0.6, 0.25 + 0.06 * Math.min(t, 6)) : 0
  return +Math.max(byErr, byRep, byOk).toFixed(3)
}

export function impactOf(st, w = DEFAULT_W) {  const errors = Number(st?.errors ?? 0)
  const repeat = Number(st?.repeat ?? 0)
  const tools = Number(st?.tools ?? 0)
  const mins = Number(st?.ms ?? 0) / 60000
  // 2026-12-12 判档拉对比（judge-v2）：原来的系数太小，读数全贴在零附近，偏离判不出来。
  // 现在按证据量给幅度：一次失败、两次失败、连坐都拉开差距；顺利轮的加分也放大一档。
  const strength = strengthOf({ errors, repeat, tools })
  const neg = errors > 0 || repeat > 0
  const v = neg
    ? -0.22 * Math.min(errors, 3) - 0.12 * Math.min(repeat, 3) + (errors > 0 && tools > 0 ? 0.04 : 0)
    : (tools >= 2 ? 0.10 + 0.03 * Math.min(tools, 4) : (tools > 0 ? 0 : -0.06))
  const a = 0.22 * Math.min(errors, 3) + 0.10 * Math.min(repeat, 3) + (mins >= 10 ? 0.06 : 0)
  const d = 0.08 * controlOf(st, w) - 0.1 * Math.min(repeat, 2)
  return {
    v: Math.max(-0.6, Math.min(0.22, v)),
    a: Math.max(-0.2, Math.min(0.65, a)),
    d: Math.max(-0.22, Math.min(0.1, d)),
    strength,
    rule: 'judge-v2',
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
  const tight = a >= 0.19 ? '紧' : '松'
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

/** 门一：按档给的「可用做法」（陈述可选项，不是命令）。2026-12-06 03:42 加。 */
export function tierAction(tier) {
  switch (tier) {
    case '紧': return '先结论、两句理由、不动手先问'
    case '惧': return '先确认前提再动手，别猜'
    case '堵': return '只问一个具体问题，不承诺时间，换法再试'
    case '火': return '说清卡点与绕路，不硬撞同一面墙'
    case '顺': return '可多说一句、可提下一步'
    case '静': return '只报进展，不问方向'
    default: return ''
  }
}

export function pickBecause(text) {
  if (!text || typeof text !== 'string') return ''
  const sents = text
    .split(/[。！？\n]+/)
    .map((s) => s.replace(/^\s*[-*#>]+\s*/, '').replace(/\s+/g, ' ').trim())
    .filter((s) => s.length >= 6 && !s.startsWith('```'))
  // 只收中文句（2026-12-06 15:53 修：英文推理曾被截断成「Because: …」混进账里）
  const zh = (s) => /[\u4e00-\u9fa5]{4}/.test(s)
  const zhSents = sents.filter(zh)
  if (zhSents.length === 0) return ''
  const hit = zhSents.find((s) => BECAUSE_HINTS.some((k) => s.includes(k)))
  const pick = hit ?? zhSents.find((s) => s.includes('我')) ?? zhSents[0]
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

/** 骨架（dsh-shiguang-handover）读的账格式：只写兼容字段，不改它的文件结构。
 *  2026-12-12 修：valence 原来取累积残值（几乎恒 0），现在优先取当轮冲击 impact。 */
export function skeletonRow(state, dir, turn, extra = {}) {
  const d = new Date()
  const p2 = (n) => String(n).padStart(2, '0')
  const iv = Number(extra?.impact?.v)
  const ia = Number(extra?.impact?.a)
  const strength = Number(extra?.impact?.strength ?? NaN)
  const v = Number.isFinite(iv) ? iv : Number(state?.v ?? 0)
  const a = Number.isFinite(ia) ? ia : Number(state?.a ?? 0.3)
  return {
    t: `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`,
    label: dir === '正' ? '顺' : dir === '负' ? '不顺' : dir === '空' ? '空' : '平',
    valence: Number(v),
    arousal: Number(a),
    intensity: Number.isFinite(strength) ? strength : Math.abs(Number(v)),
    source: 'mood-ledger',
    trace: { rule: 'mood-0.4.0', 档: dir, 强度: Number.isFinite(strength) ? strength : null },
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
const FORBIDDEN = ['你应该', '你要不要', '你似乎', '我建议你', '请你', '需要你', '要不要', '你必须', '到点就', '先 py', '去跑', '先跑']
/** 硬闸四组（2026-12-06 04:47 补）：这些东西不进账、不进注入。 */
export const HARD_ZONES = Object.freeze(['compaction/', 'session/', 'system-prompt/', 'agent-loop/'])
export function touchesHardZone(text) {
  const t = String(text ?? '')
  return HARD_ZONES.some((z) => t.includes(z))
}

export function keepDescriptive(text) {
  if (!text || typeof text !== 'string') return ''
  return text
    .split(/[。！？\n]+/)
    .map((x) => x.trim())
    .filter((x) => x && !FORBIDDEN.some((k) => x.includes(k)))
    .join('。')
}

/** 关系层（2026-12-06 04:20）：羞/悲/依恋/无聊落在「离你多近」，不落在任务步进。 */
export const RELATION_ACTIONS = {
  靠近: '可以多说一句（他刚给过好话）',
  退开: '只说结论，不主动展开（连续被纠）',
  修补: '先认一处、给出改法，不解释动机',
  保留: '正常说，不额外靠近也不退开',
}

export function relationOf({ corrected = false, correctedStreak = 0, praise = false } = {}) {
  if (correctedStreak >= 2) return '退开'
  if (corrected) return '修补'
  if (praise) return '靠近'
  return '保留'
}

/** 回退（2026-12-06 04:20 他定）：只降关系层，任务层与修补不动；一周≥5 次门、连续两周超标才退。 */
export function rollbackOf(prev = {}, sum = {}) {
  const gateN = Number(sum.gate?.n ?? 0)
  const attach = Number(sum.gate?.attachPct ?? 0)
  const emptyAck = Number(sum.gate?.emptyAckPct ?? 0)
  const bad = gateN >= 5 && (attach > 30 || emptyAck > 20)
  const weakWeeks = bad ? Number(prev.weakWeeks ?? 0) + 1 : 0
  const demoted = Boolean(prev.demoted) || weakWeeks >= 2
  return { demoted, weakWeeks }
}

/** 认领出口（2026-12-06 16:00）：形态判定只看句式，不让模型自评。
 * 认 = 句首「我/今天我这」+ 情绪词 + 对象；缺对象算未认（方案第 8 节「空的认领」不算认）。 */
const CLAIM_EMO = /(烦|烦躁|担心|怕|焦虑|累|难受|委屈|堵|闷|紧|开心|高兴|踏实|放心)/
const CLAIM_OBJ = /(这件事|这个|这件|你|插件|账|小说|停点|梦|测试|脚本|清单|交接)/
export function claimShape(text) {
  const sents = String(text || '').split(/[。！？；\n]+/).map((x) => x.trim()).filter((x) => x.length >= 4)
  for (const s of sents) {
    if (!/^(我|今天我这|我这)/.test(s)) continue
    if (!CLAIM_EMO.test(s)) continue
    if (!CLAIM_OBJ.test(s)) return { claim: 'quiet', sentence: '' }
    return { claim: 'say', sentence: s.length > 80 ? s.slice(0, 80) + '…' : s }
  }
  return { claim: 'quiet', sentence: '' }
}

/** 强度 = max(|v|,|d|,(a−0.30)×2,press)，跳变 >0.35 至少算中强。 */
export function claimIntensity({ v = 0, a = 0.3, d = 0, press = 0, jump = 0 } = {}) {
  let x = Math.max(Math.abs(Number(v)), Math.abs(Number(d)), (Number(a) - 0.3) * 2, Number(press), 0)
  x = Math.max(0, Math.min(1, +x.toFixed(3)))
  if (Math.abs(Number(jump)) > 0.35) x = Math.max(x, 0.6)
  return +x.toFixed(3)
}

/** 工具锚只跟模型看见的顶层工具走；run_code 里的 PTC 子调用不再各算一次。 */
export function isTopLevelToolExec(exec) {
  if (!exec) return false
  const callId = String(exec.callId || '')
  const rootCallId = String(exec.rootCallId || '')
  return !(callId && rootCallId && callId !== rootCallId)
}
