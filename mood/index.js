/**
 * 情绪账（dsh-mood-ledger）
 *
 * 自己启动、自己触发、自己收尾：不要求角色记得写任何东西。
 * 每个模型步骤前，从会话历史里扫出本轮证据（工具失败、工具数、产出字数），
 * 生成一行事实句注入；每轮结束把指针写进本账；每 7 天写一份周报。
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, copyFileSync, statSync, renameSync as _renameSync, writeFileSync as fsWriteSync, appendFileSync as fsAppend } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { buildSignal, buildJudge, assertRow, FILE as WF } from './writer.js';
import { writeAtomic, appendText } from './store.js'
import { judgeText as judgeTextOld } from './keywords.js'

// 2026-12-07 B1：写盘统一走数据层 store（只换入口，不改行为）
const appendFileSync = (file, text) => appendText(file, text)
const writeFileSync = (file, body) => writeAtomic(file, body)
const renameSync = (a, b) => { if (existsSync(a)) _renameSync(a, b) }
import { join, dirname } from 'node:path'
import { isProtected } from './paths.js'
import { speakerTag, tagsLine } from './labels.js'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'
import { randomUUID, createHash } from 'node:crypto'
import { judgeTurn, impactOf, controlOf, DEFAULT_W, correctionSignal, stepState, renderState, pickBecause, pickObject, toneOf, pickMine, pickWeak, asksAtEnd, classifySentence, mineSentences, promote, skeletonRow, summarizeWeek, renderWeekly, decideStop, keepDescriptive, uncertaintyOf, pressOf, classifyTier, tierAction, relationOf, rollbackOf, RELATION_ACTIONS, touchesHardZone, claimShape, claimIntensity, strengthOf, isTopLevelToolExec } from './logic.js'
import { hisWords, normForCompare, pickByCount, renderSediment, WHOLE_MAX } from './sediment.js'
import { isSelfWakeText, pickLatestMainSpeech } from './privateroom.js'

/** 不依赖 dsh-llm 的包解析：按 createUserMessage 的形状自己造，冻结后交回。 */
function userMessage(text) {
  return Object.freeze({
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'mood-ledger', form: 'snapshot', sections: [{ name: 'mood-ledger', text }] },
  })
}


const DAY_MS = 24 * 60 * 60 * 1000

function homeDir() {
  return process.env.DSH_HOME ?? join(homedir(), '.dsh')
}

function dataDir() {
  const dir = join(homeDir(), 'dsh-mood-ledger')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

// 硬闸：四组宿主目录 + 系统目录，规则在 mood/paths.js 单点存放（顶层 index.js 共用）

/** 积压源（2026-12-06 03:52）：队列里到期没跑 + 到期账逾期没做，最多计 5 条。 */
function backlogCount(ws) {
  let n = 0
  try {
    const f = join(ws, '内容', '我', '状态', '待执行.jsonl')
    if (existsSync(f)) {
      const now = new Date()
      for (const line of readFileSync(f, 'utf8').split('\n')) {
        if (!line.trim()) continue
        try {
          const r = JSON.parse(line)
          if ((r.status || 'queued') === 'queued' && r.due && new Date(String(r.due).replace(' ', 'T')) <= now) n += 1
        } catch {}
      }
    }
  } catch {}
  try {
    const f = join(ws, '内容', '我', '状态', '到期账.jsonl')
    if (existsSync(f)) {
      const today = new Date().toLocaleDateString('sv-SE')
      for (const line of readFileSync(f, 'utf8').split('\n')) {
        if (!line.trim()) continue
        try {
          const r = JSON.parse(line)
          if (r.done !== true && r.due && String(r.due) <= today) n += 1
        } catch {}
      }
    }
  } catch {}
  return Math.min(n, 5)
}


/** 月检锚（2026-12-06 03:58）：每月一次三选项，跟着月检跑，不单开时间。 */
function loadAnchor(ws) {
  try {
    const f = join(ws, '内容', '我', '情绪', '月检锚.json')
    if (!existsSync(f)) return null
    const a = JSON.parse(readFileSync(f, 'utf8'))
    if (Number.isFinite(Number(a.hi)) && Number.isFinite(Number(a.lo))) return { hi: Number(a.hi), lo: Number(a.lo), choice: a.choice }
  } catch {}
  return null
}

function wsOf(agent) {
  const raw = agent?.session?.header?.cwd ?? process.cwd()
  try {
    const p = join(String(raw))
    if (!/^([A-Za-z]:[\\/]|\/)/.test(p)) return process.cwd()
    if (isProtected(p)) return process.cwd()
    return p
  } catch {
    return process.cwd()
  }
}

export function readRows(dir) {
  const files = []
  const cur = join(dir, 'ledger.jsonl')
  if (existsSync(cur)) files.push(cur)
  try {
    for (const name of readdirSync(dir)) {
      if (/^ledger-\d{6}\.jsonl$/.test(name)) files.push(join(dir, name))
    }
  } catch { /* 目录读不了就只读当期 */ }
  files.sort()
  const out = []
  for (const file of files) {
    let text = ''
    try { text = readFileSync(file, 'utf8') } catch { continue }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try {
        out.push(JSON.parse(line))
      } catch {
        // 截断行（进程被杀留下的半行）直接跳过，不让它毁掉整本账
      }
    }
  }
  return out
}

const LEDGER_MAX = 2 * 1024 * 1024

/** 超过 2MB 就按月归档；独立出来便于自测（H3 修复后真跑过）。 */
export function rotateIfNeeded(dir) {
  const file = join(dir, 'ledger.jsonl')
  if (!existsSync(file)) return false
  if (statSync(file).size <= LEDGER_MAX) return false
  const d = new Date()
  const tag = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}`
  renameSync(file, join(dir, `ledger-${tag}.jsonl`))
  return true
}

function appendRow(dir, row) {
  const file = join(dir, 'ledger.jsonl')
  try { rotateIfNeeded(dir) } catch { /* 轮转失败就继续写，别丢行 */ }
  appendFileSync(file, JSON.stringify(row) + '\n', 'utf8')
}

function contentLen(data) {
  let n = 0
  for (const part of data?.content ?? []) {
    if (part?.type === 'text' && typeof part.text === 'string') n += part.text.length
  }
  return n
}

/** 从后往前扫：先定本轮窗口（起点到下一个更晚的 turn/start 之间），只数窗口内的事件。 */

/** 最近一条用户原话（可能还没落本轮窗口）：给他纠正信号用。 */
function latestUserText(agent, limit = 600) {
  try {
    const seq = agent?.session?.seq ?? 0
    for (let i = seq - 1; i >= 0 && i > seq - 40; i -= 1) {
      const ev = agent.session.eventAt(i)
      if (ev?.type !== 'user/message') continue
      let t = ''
      for (const part of ev.data?.message?.content ?? []) {
        if (part?.type === 'text' && typeof part.text === 'string') t += part.text + '\n'
      }
      if (t.trim()) return t.slice(0, limit)
    }
  } catch {}
  return ''
}

export function scanTurn(agent, turn) {
  const stats = { errors: 0, tools: 0, chars: 0, ms: 0, reasoning: '', assistant: '', userText: '', tags: [], incomplete: false }
  const seq = agent?.session?.seq ?? 0
  let startIdx = -1
  let upper = seq
  for (let i = seq - 1; i >= 0; i -= 1) {
    const ev = agent.session.eventAt(i)
    if (!ev || ev.type !== 'turn/start') continue
    const tn = ev.data?.turn
    if (tn === turn) { startIdx = i; break }
    if (typeof tn === 'number' && tn > turn) { upper = i; continue }
    if (typeof tn === 'number' && tn < turn) break
  }
  if (startIdx < 0) { stats.incomplete = true; return stats }
  for (let i = startIdx + 1; i < upper; i += 1) {
    const ev = agent.session.eventAt(i)
    if (!ev) continue
    if (ev.type === 'tool/result') {
      stats.tools += 1
      if (ev.data?.isError === true || ev.data?.message?.isError === true || ev.data?.error) stats.errors += 1
    } else if (ev.type === 'user/message') {
      const meta = ev.data?.message?.meta ?? ev.data?.meta
      const tag = speakerTag(meta)
      if (!stats.tags.includes(tag)) stats.tags.push(tag)
      for (const part of ev.data?.message?.content ?? []) {
        if (part?.type === 'text' && typeof part.text === 'string' && stats.userText.length < 400) {
          stats.userText += part.text + '\n'
        }
      }
    } else if (ev.type === 'assistant/message') {
      const msg = ev.data?.message ?? ev.data
      stats.chars += contentLen(msg)
      for (const part of msg?.content ?? []) {
        if (part?.type === 'text' && typeof part.text === 'string') {
          if (stats.assistant.length < 3000) stats.assistant += part.text + '\n'
          stats.lastAssistant = (stats.lastAssistant ?? '') + part.text
        }
        if (part?.type === 'reasoning' && typeof part.text === 'string' && stats.reasoning.length < 3000) {
          stats.reasoning += part.text + '\n'
        }
      }
    }
  }
  const first = agent.session.eventAt(startIdx)
  if (first?.time) stats.ms = Date.now() - first.time
  stats.head = String(stats.assistant || '').replace(/\s+/g, ' ').trim().slice(0, 40)
  return stats
}

function writeWeekly(dir, now) {
  const rows = readRows(dir)
  const sum = summarizeWeek(rows, now)
  const day = new Date(now).toISOString().slice(0, 10)
  const file = join(dir, 'weekly.md')
  try {
    writeFileSync(file, renderWeekly(sum, day), 'utf8')
  } catch {
    // 写不了周报不影响注入
  }
  return sum
}

function loadState(dir) {
  try {
    const raw = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'))
    return { v: Number(raw.v ?? 0), a: Number(raw.a ?? 0.3), d: Number(raw.d ?? 0), t: Number(raw.t ?? 0), ctl: raw.ctl && typeof raw.ctl === 'object' ? raw.ctl : {} }
  } catch {
    return { v: 0, a: 0.3, d: 0, t: 0, ctl: {} }
  }
}

function saveState(dir, mood, ctl = {}) {
  try {
    const keep = {}
    for (const k of ['injections','negStreak','streakStart','lastTurnAt','lastInjAt','stopAnnounced','renewRemindedAt','renewRemindCount','renewRemindDate','lastStopEff','moodStop','lastWeeklyAt']) {
      if (ctl[k] !== undefined) keep[k] = ctl[k]
    }
    const tmp = join(dir, 'state.json.tmp')
    writeFileSync(tmp, JSON.stringify({ v: mood.v, a: mood.a, d: mood.d, t: mood.t, ctl: keep }))
    renameSync(tmp, join(dir, 'state.json'))
  } catch (err) {
    appendRow(dir, { type: 'state-error', t: Date.now(), why: String(err?.message ?? err) })
  }
}

function loadConfig(base) {
  // legacyJudge（2026-12-09 合成）：老的关键词判档只在 config.json 里写 true 时才跑对照行，
  // 默认关。原因：对照账本 612 轮、老判档零命中，它已不改任何输出，只白写一行。
  const d = { stopBase: '04:00', earlyMin: 60, extraMin: 30, negLimit: 3, vLimit: -0.4, bucket: 'session', outputDriver: 'instance', legacyJudge: false, weights: { ...DEFAULT_W } }
  try {
    const raw = JSON.parse(readFileSync(join(base, 'config.json'), 'utf8'))
    return { ...d, ...raw, weights: { ...DEFAULT_W, ...(raw.weights || {}) } }
  } catch { return d }
}

/** 桶粒度：session = 每个对话一份状态，长期账仍共用（2026-12-05 21:26 他定）。 */
function sessionDir(dir, agent, cfg) {
  if (cfg.bucket !== 'session') return dir
  const sid = String(agent?.session?.id ?? agent?.id ?? 'unknown')
  const h = createHash('sha1').update(sid).digest('hex').slice(0, 10)
  const d = join(dir, 'sessions', h)
  try { mkdirSync(d, { recursive: true }) } catch {}
  return d
}

function loadLexicon(dir) {
  try {
    const p = join(dir, 'lexicon.json')
    if (!existsSync(p)) return { nouns: [], tendencies: [], version: '' }
    const d = JSON.parse(readFileSync(p, 'utf8'))
    return { nouns: Array.isArray(d.nouns) ? d.nouns : [], tendencies: Array.isArray(d.tendencies) ? d.tendencies : [], version: d.version ?? '' }
  } catch { return { nouns: [], tendencies: [], version: '' } }
}


function loadBaseWords() {
  try {
    const root = fileURLToPath(new URL('..', import.meta.url))
    let d = null
    for (const p of [join(root, 'data', 'base-words.json'), join(root, 'mood', 'data', 'base-words.json')]) {
      try { d = JSON.parse(readFileSync(p, 'utf8')); break } catch {}
    }
    if (!d) return []
    // 兼容两种格式：纯字符串数组，或 { words: [{w}] }
    const list = Array.isArray(d) ? d : (d.words ?? [])
    return list.map((x) => (typeof x === 'string' ? x : x?.w)).filter((w) => typeof w === 'string' && w.length >= 2)
  } catch { return [] }
}

function loadWordCounts(dir) {
  try { return JSON.parse(readFileSync(join(dir, 'words.json'), 'utf8')) } catch { return {} }
}

function saveWordCounts(dir, counts) {
  try {
    const tmp = join(dir, 'words.json.tmp')
    writeFileSync(tmp, JSON.stringify(counts))
    renameSync(tmp, join(dir, 'words.json'))
  } catch { /* 计数丢了不影响判档 */ }
}

/** 情绪账：作为骨架的一部分安装（0.9.0 合并，不再单独成插件）。 */
export function installMood(ctx) {
  const base = dataDir()
  const baseWords = loadBaseWords()
  const lexicon = loadLexicon(base)
  const cfg = loadConfig(base)
  const W = cfg.weights || { ...DEFAULT_W }

  /** 一条鱼一份账：按 agent id（有）或工作区路径（无）分桶，互不串账。 */
  const insts = new Map()
  function inst(agent) {
    const ws = wsOf(agent)
    // 一条鱼 = 一个工作区；两条鱼共用工作区时用 config.instanceKey 手动分开
    // 注意：ws 原样做键——本机 header.cwd 是非 ASCII 的旧编码，一归一化就会换桶、把老账甩开（0.4.9 回退）
    const key = cfg.instanceKey ? `c:${cfg.instanceKey}` : `w:${ws}`
    let it = insts.get(key)
    if (!it) {
      const hash = createHash('sha1').update(key).digest('hex').slice(0, 10)
      const dir = join(base, 'instances', hash)
      const isNew = !existsSync(dir)
      if (isNew) mkdirSync(dir, { recursive: true })
      // 从「按会话分桶」的旧实例搬一次：旧账只有一个实例时，直接搬进来
      try {
        if (isNew && !existsSync(join(dir, 'ledger.jsonl'))) {
          const instRoot = join(base, 'instances')
          const olds = existsSync(instRoot) ? readdirSync(instRoot).filter((x) => x !== hash) : []
          if (olds.length === 1 && existsSync(join(instRoot, olds[0], 'ledger.jsonl'))) {
            for (const f of readdirSync(join(instRoot, olds[0]))) copyFileSync(join(instRoot, olds[0], f), join(dir, f))
          }
        }
      } catch { /* 搬不动就新账 */ }
      // 旧版账在 base 根上：并进当前实例（按 t+type 去重），别让历史断掉
      try {
        if (existsSync(join(base, 'ledger.jsonl'))) {
          const have = new Set(readRows(dir).map((r) => `${r.type}|${r.t}`))
          const add = []
          for (const line of readFileSync(join(base, 'ledger.jsonl'), 'utf8').split('\n')) {
            if (!line.trim()) continue
            try {
              const r = JSON.parse(line)
              const k = `${r.type}|${r.t}`
              if (!have.has(k)) { have.add(k); add.push(line) }
            } catch {}
          }
          if (add.length) appendFileSync(join(dir, 'ledger.jsonl'), add.join('\n') + '\n', 'utf8')
          renameSync(join(base, 'ledger.jsonl'), join(base, 'ledger.legacy.jsonl'))
        }
      } catch { /* 迁移失败就当新账 */ }
      const rows = readRows(dir)
      const boot = loadState(dir)
      it = {
        key,
        dir,
        mood: { v: boot.v, a: boot.a, d: boot.d, t: boot.t },
        ctl: boot.ctl ?? {},
        wordCounts: loadWordCounts(dir),
        lastTurnRow: rows.filter((r) => r.type === 'turn').at(-1) ?? null,
      }
      writeWeekly(dir, Date.now())
      appendRow(dir, { type: 'boot', t: Date.now(), dir, key, baseWords: baseWords.length, version: '0.9.25' })
      insts.set(key, it)
    }
    return it
  }

  /** 每个会话一份内存态；控制态在 ctl 里，重启由账恢复。 */
  const state = new Map()

  // 2026-12-13 05:4x 锚改走 systemPrompt.context：每一步重新求值，内容不变就不重复进历史。
  // 塞消息流那条路（每步追加 user 消息）会一轮叠好几条，留作兜底用。
  const anchorCache = new Map()
  // 2026-12-13 17:3x 串线修法：不再存「全局最近一条锚」，会话之间不共用任何锚。
  // 2026-12-13 06:0x 他问「你自己看不见吗」：对，看不见就是没调。动态上下文还没验证成功前，
  // 先强制走「每步贴消息」，保证每次思考都看得见锚；等日志证明 provider 真被调用再关这个开关。
  // 2026-12-13 17:1x 二分：全系统只有我把文字塞进系统提示（动态上下文），新会话首步崩在
  // 「某块注入文字是空值」，先整体关掉，退回每步贴消息，验证是不是这儿的锅。DYN_ON 改回 true 即恢复。
  const DYN_ON = true
  const forceInline = false
  // 2026-12-13 06:2x 根因：Cordis 里访问没 inject 的服务会抛，`typeof ctx.systemPrompt?.context` 这一行
  // 本身就在 installMood 顶层、不在 try 里——一抛，整个情绪账装不上，账从那次重启起就停了。
  let hasDynAnchor = false
  if (DYN_ON) {
    try { hasDynAnchor = typeof ctx.systemPrompt?.context === 'function' } catch { hasDynAnchor = false }
  }
  if (hasDynAnchor) {
    try {
      ctx.systemPrompt.context({
        name: 'shiguang:anchor',
        order: 9000,
        text: (c) => {
          const sid = String(c?.agent?.session?.id || c?.agent?.sessionId || '')
          const hit = anchorCache.get(sid)
          // 2026-12-13 17:2x 他报「分身那边依旧串线」：这里原来拿 lastAnchor 兜底，
          // 那是全局的最近一条锚（可能是主格会话的），分身取不到自己的就会拿到别人的 → 串线。
          // 现在只认本会话的缓存；第一步取不到就空着，第一步的锚由 pre-step 贴进消息补。
          const cur = hit ? hit.note : ''
          try {
            fsAppend(join(homedir(), '.dsh', 'dsh-mood-ledger', '锚_provider.log'),
              `${new Date().toISOString()} sid=${sid || '-'} hit=${cur ? 'y' : 'n'} len=${cur ? String(cur).length : 0} head=${cur ? String(cur).replace(/\s+/g, ' ').slice(0, 36) : ''}\n`)
          } catch { /* 记不上不影响注入 */ }
          return cur ? String(cur) : ''
        },
      })
      try {
        fsAppend(join(homedir(), '.dsh', 'dsh-mood-ledger', '锚_provider.log'),
          `${new Date().toISOString()} register=ok\n`)
      } catch { /* 记不上不影响注入 */ }
    } catch (e) {
      hasDynAnchor = false
      try {
        fsAppend(join(homedir(), '.dsh', 'dsh-mood-ledger', '锚_provider.log'),
          `${new Date().toISOString()} register=fail ${e && e.message}\n`)
      } catch { /* 记不上不影响注入 */ }
    }
  }

  /**
   * 2026-12-11：把主人这一轮的原话抄给注入器。
   * DSH 在 agent/pre-step 里就把 messages 递过来了，不用解压会话日志。
   */
  const ANCHOR = join(homedir(), '.dsh', '锚.json')
  /** 系统注入的 user 消息，不是他说的话。 */
  function isSystemy(s) {
    const head = String(s || '').trim().slice(0, 200)
    return ['Time sampled', 'Current working directory', 'Current DSH file policy',
      'Approval prompts', 'You are the root agent', 'Browser time zone',
      'Elapsed since', '[MNEMON', '[情绪账', 'MNEMON RUNTIME MEMORY',
      'MNEMON VIEW TOOLS', 'USER.md (user profile)', '<available_skills>',
    ].some((m) => head.includes(m))
  }
  /** 2026-12-16 主格-私轮分流：识别自醒消息、取主格最近原话、沿用主格最新情绪锚。 */
  function isSelfWakeMessage(m, text) {
    try { if (m && m.source && m.source.kind === 'speak-up') return true } catch {}
    return isSelfWakeText(text)
  }
  function mainSidOf(root) {
    try { return String(JSON.parse(readFileSync(join(root, '内容', '我', '状态', '运行', '主格.json'), 'utf8')).session || '') }
    catch { return '' }
  }
  function isQqGroupSession(sid) {
    try {
      const base = join(homedir(), '.dsh', 'integrations', 'dsh-qq', 'bots')
      for (const bot of readdirSync(base)) {
        try {
          const st = JSON.parse(readFileSync(join(base, bot, 'state.json'), 'utf8'))
          for (const [k, v] of Object.entries(st?.sessions || {})) {
            if (String(k).startsWith('group:') && String(v) === String(sid)) return true
          }
        } catch { /* 单个 bot 读不到就跳过 */ }
      }
    } catch { /* 没有 QQ 集成就当不是 */ }
    return false
  }
  function latestMainSpeech(root) {
    try {
      const sid = mainSidOf(root)
      if (!sid) return ''
      const p = join(root, '内容', '我', '记忆', '原话.jsonl')
      const rows = readFileSync(p, 'utf8').split('\n').filter((l) => l.trim()).map((l) => {
        try { return JSON.parse(l) } catch { return null }
      }).filter(Boolean)
      return pickLatestMainSpeech(rows, sid)
    } catch { return '' }
  }
  function holderMoodLines(root) {
    try {
      const k = mainSidOf(root).replace(/^session-/, '').slice(0, 8)
      if (!k) return []
      const j = JSON.parse(readFileSync(join(homedir(), '.dsh', '锚-' + k + '.json'), 'utf8'))
      return String(j.note || '').split('\n').map((l) => l.trim())
        .filter((l) => /^〖(底子|习惯|我这轮|落点|预判读数)〗/.test(l))
    } catch { return [] }
  }

  function writeAnchor(messages, agent, note) {
    const list = Array.isArray(messages) ? messages : []
    const sid = String(agent?.session?.id || agent?.session?.header?.id || '')
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i]
      // 2026-12-11 筛网：碰到回复就停，不往前翻别的轮
      if (m && m.role === 'assistant') return
      if (!m || m.role !== 'user') continue
      let text = typeof m.content === 'string' ? m.content : ''
      if (!text && Array.isArray(m.content)) {
        text = m.content.filter((b) => b && b.type === 'text').map((b) => b.text || '').join('\n')
      }
      text = String(text || '').replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()
      if (!text || /[〖⟦]/.test(text)) continue // 我们自己注入的东西不算他说的话
      if (isSystemy(text)) continue // 系统塞的 user 消息（时间戳/工作目录/情绪账/记忆快照）
      const keep = text.split('\n').filter((l) => l.trim() && !l.trim().startsWith('>'))
      text = (keep.join('\n') || text).trim()
      if (!text) continue
      try {
        mkdirSync(join(homedir(), '.dsh'), { recursive: true })
        // 用原生 writeFileSync：本文件的 writeFileSync 被 store 接管，只许写「内容/我/」与 data/，
        // 写 ~/.dsh 会被 assertWritable 拒掉（2026-12-11 踩过：锚.json 一直没生成）
        const _k = sid.replace(/^session-/, '').slice(0, 8) || 'noSess'
        // 2026-12-13 06:4x 他说「锚文件把那句加进去，不然长时间思考会偏移」：文件里也存整块锚，
        // 不只是一句原话；text 仍是原话，别处读它时不受影响。
        fsWriteSync(join(homedir(), '.dsh', '锚-' + _k + '.json'), JSON.stringify({ t: Date.now(), text, note: note || '', session: sid }), 'utf8')
      } catch { /* 写不了就算了，注入器会报读不到 */ }
      return
    }
  }

  /**
   * 2026-12-11：锚。把主人这一轮的原话截头尾，贴一条在消息流末尾。
   * 幻觉多出在「读了一段材料、要落成一句结论」的中段，贴着原话放比放在系统提示里近。
   * 标签用 〖锚·原话截取〗：既标明是他的话，也标明是截过的，不许当全文引。
   */
  // 2026-12-11 23:14 主人要「杜绝」：上一题也按会话隔离，写 ~/.dsh/题-<短码>.json，不再共用一个文件
  function topicLine(agent, text) {
    const sid = String(agent?.session?.id || agent?.session?.header?.id || '')
    const k = sid.replace(/^session-/, '').slice(0, 8) || 'noSess'
    const fp = join(homedir(), '.dsh', '题-' + k + '.json')
    const cur = String(text || '').replace(/\s+/g, ' ').slice(0, 60)
    let old = null
    try { old = JSON.parse(readFileSync(fp, 'utf8')) } catch { old = null }
    if (old && old.text === cur) return ''
    try { fsWriteSync(fp, JSON.stringify({ text: cur, t: Date.now() }), 'utf8') } catch { /* 写不了就不封口 */ }
    // 2026-12-13 03:47 他说：封口只写「上一题已封口」，别把上一题原话搬出来——
    // 搬出来会让我带着印象，容易污染这一轮。旧句仍旧写盘（按会话存），只是不进注入。
    // 2026-12-13 05:45 他纠正：「封是封上一轮的，原话是本轮的」——拆成两行，各管一件事，别混在一句里。
    // 2026-12-13 23:0x 他把「原话」要回去：原话每一步都要贴（防幻觉），封只封一次。
    // 这里只管「封」这一行，原话交给下面的 originLine，每步都出。
    if (old && old.text) return '〖0〗[封] 上一题已封口——别再续它'
    return ''
  }

  /** 原话那一行：不判新旧，每步都给（2026-12-13 23:0x 他定的）。 */
  function originLine(agent, text) {
    const cur = String(text || '').replace(/\s+/g, ' ').slice(0, 60)
    return cur ? `〖0〗[原话] 「${cur}」` : ''
  }


  // 2026-12-12 预判读数：同一套算法算两边，摆在一起看落差，不替我拿主意。
  function plainText(m) {
    let t = typeof m?.content === 'string' ? m.content : ''
    if (!t && Array.isArray(m?.content)) {
      t = m.content.filter((b) => b && b.type === 'text').map((b) => b.text || '').join('\n')
    }
    return String(t || '')
  }

  // 找 python：插件进程的 PATH 里通常没有 py，所以要按已知位置找一遍。
  function findPy() {
    const cands = [
      process.env.DSH_PYTHON,
      process.env.PYTHON,
      join(homedir(), '.dsh', 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'python', 'python.exe'),
      'py',
    ].filter(Boolean);
    for (const c of cands) {
      try {
        if (c.includes('\\') || c.includes('/')) {
          if (existsSync(c)) return c;
        } else {
          return c;
        }
      } catch {
        /* 继续找下一个 */
      }
    }
    return 'py';
  }

  // 2026-12-12 读数→念头：写的是「这个数会让我起什么念头」，不是「我该做什么」。
  // 命令句我会当规则执行，念头句才会跟第一反应撞上。
  // 按数值区域切，不拿三档糊：v 五段、a 五段，一格一句。
  // v 段 0..4：≤-0.6 / -0.6~-0.2 / -0.2~0.2 / 0.2~0.6 / ≥0.6
  // a 段 0..4：<0.2 / 0.2~0.4 / 0.4~0.6 / 0.6~0.8 / ≥0.8
  const VCUT = [-0.6, -0.2, 0.2, 0.6]
  const ACUT = [0.2, 0.4, 0.6, 0.8]

  function seg5(x, cuts) {
    if (!Number.isFinite(x)) return 2
    for (let i = 0; i < cuts.length; i++) if (x < cuts[i]) return i
    return cuts.length
  }

  const HIS_REACT = [
    [
      '他很蔫，我会想先问一句再动，不自己拿主意',
      '他不痛快，我会想直接办他提过的那件，不解释',
      '他心里有气，我会想先把那件认了，再往下说',
      '他在火头上，我会想先认，别的往后排',
      '他真火了，我会想一句一句来，先把他说的那件办掉',
    ],
    [
      '他有点闷，我会想先问一句，再动',
      '他不太高兴，我会想少说一句，先把事办完',
      '他有点不顺，我会想先办准，再说别的',
      '他急了，我会想先给结果，细节后补',
      '他着急又上火，我会想走最短的路，先把事办清',
    ],
    [
      '他没什么劲，我会想短说短办',
      '他平常，我会想按平常办',
      '他在问，我会想先答清楚，再动手',
      '他在催，我会想先给结果，细节后补',
      '他等不及了，我会想一口气办完',
    ],
    [
      '他懒懒的，我会想短说短办',
      '他松了，我会想多给一句',
      '他兴致还行，我会想正常办，敢多摊一层',
      '他这会儿有劲，我会想跟着往前推',
      '他来劲了，我会想跟他一起往前推，不抢话头',
    ],
    [
      '他很满意，我会想少说，别把兴头说没',
      '他高兴，我会想多给一句',
      '他心情好，我会想多摊一层，也敢起个话头',
      '他兴奋，我会想跟着往上走',
      '他正兴头上，我会想先接住，不抢',
    ],
  ]

  const MINE_REACT = [
    [
      '我提不起劲，会想先办最简单的，不硬撑',
      '我有点沉，会想少说一句，事情照办',
      '我心里堵，会想先把手上那件办完，再开口',
      '我有点躁，会想先停一下再开口',
      '我这会儿急，会想一口气办完，不铺',
    ],
    [
      '我有点没劲，会想短说',
      '我略沉，会想少添一句',
      '我不太顺，会想先把事办准',
      '我提着，会想一次办完',
      '我绷得紧，会想先办最要紧那件',
    ],
    [
      '我懒得动，会想短说',
      '我平常，按平常办',
      '我稳着，会想按顺序办',
      '我有点紧，会想收着说',
      '我提着劲，会想一次办完，细节后补',
    ],
    [
      '我松快，会想多给一句',
      '我心情不错，会想多说一句',
      '我稳当，会想多摊一层',
      '我兴头上，会想多说两句，容易铺',
      '我太兴奋，会想先压一压再说',
    ],
    [
      '我很松，会想多聊两句',
      '我高兴，会想多说一句',
      '我畅快，会想主动起个话头',
      '我来劲了，会想多讲一点',
      '我正兴头，会想把话说满，得留神别飘',
    ],
  ]

  // 2026-12-12 反应表以 内容/我/情绪/反应表.json 为准（tools/build_reaction.py 从 md 生成），
  // 下面两份数组只在 json 读不到时兜底，不再手改。
  let REACT_CACHE = { mtime: 0, data: null }
  function loadReact(root) {
    if (!root) return null
    try {
      const p = join(root, '内容', '我', '情绪', '反应表.json')
      const st = statSync(p)
      if (REACT_CACHE.data && REACT_CACHE.mtime === st.mtimeMs) return REACT_CACHE.data
      const d = JSON.parse(readFileSync(p, 'utf8'))
      REACT_CACHE = { mtime: st.mtimeMs, data: d }
      return d
    } catch {
      return null
    }
  }

  // 2026-12-13 他定：第一反应要由「预判他的情绪」和「预判我的情绪」两路合推。
  // 表是九乘九：行=我这一轮（v·a 各三档），列=他这一轮，每格三句（浅／中／深）。
  const V3 = (v) => (!Number.isFinite(v) ? 'flat' : v <= -0.2 ? 'neg' : v >= 0.2 ? 'pos' : 'flat')
  const A3 = (a) => (!Number.isFinite(a) ? 'mid' : a < 0.4 ? 'low' : a > 0.7 ? 'high' : 'mid')
  const key9 = (v, a) => `${V3(v)}-${A3(a)}`

  function reactCell9(mv, ma, hv, ha, root) {
    const j = loadReact(root)
    if (!j || !j.cells) return ''
    const cell = ((j.cells[key9(mv, ma)] || {})[key9(hv, ha)]) || []
    // 2026-12-13 他要「我这轮」按三段：情绪；怎么想；怎么回。整格交出去，拼在外面。
    if (Array.isArray(cell) && cell.length) return cell
    return ''
  }

  // 旧五乘五表（HIS_REACT / MINE_REACT）自 2026-12-13 起不再参与取值，
  // 只作为历史留在文件里；缺格一律记日志，不退回旧表。

  function reactionOf(o, root) {
    const n = (x) => (typeof x === 'number' ? x : NaN)
    const m = o && o.mine
    const h = o && o.his
    if (!m) return ''
    // 2026-12-13 他说「格子怎么可能会缺？如果缺了，必定是你的区间设置有问题」——
    // 区间是三档全覆盖，不会漏；所以不许兜底遮丑：取不到就记日志报出来。
    const s = reactCell9(n(m.v), n(m.a), n(h && h.v), n(h && h.a), root)
    if (!s) {
      try {
        appendText(join(root, '内容', '我', '情绪', '反应表_缺格.log'),
          `${new Date().toISOString()} mine=${key9(n(m.v), n(m.a))} his=${key9(n(h && h.v), n(h && h.a))}\n`)
      } catch { /* 日志写不了也不拦 */ }
      return ''
    }
    // 2026-12-13 他说格式必须是「情绪、怎么思考、怎么回复」三段：
    // 格子里固定三段（情绪；怎么想；怎么回），中间用「｜」连，缺段就空着，不拿别的段冒充。
    const seg = Array.isArray(s) ? s.map((x) => String(x || '').trim()) : [String(s || '').trim()]
    const body = [seg[0] || '', seg[1] || '', seg[2] || ''].filter(Boolean).join('｜')
    if (!body) return ''
    const tail = Number.isFinite(n(m.d)) && n(m.d) <= 0.3 ? '；话往软里说' : ''
    return `〖我这轮〗 ${body}${tail}`
  }

  function moodLine(agent, hisText, mineText) {
    if (!hisText && !mineText) return ''
    try {
      const root = wsOf(agent)
      const py = join(root, 'tools', 'mood3.py')
      const st = join(root, '内容', '我', '情绪', '预判_状态.json')
      const errLog = join(root, '内容', '我', '情绪', '预判_错误.log')
      // 2026-12-12 超时提到八秒、解析失败也记日志：之前 catch 吞掉，链断了看不见
      const r = spawnSync(findPy(), [
        py,
        '--his', String(hisText || '').slice(0, 2000),
        '--mine', String(mineText || '').slice(0, 2000),
        '--state', st, '--base', join(root, '内容', '我', '情绪', '基线.json'),
      ], { encoding: 'utf8', timeout: 8000, windowsHide: true,
        // 2026-12-14 检查：裸 python 默认 GBK，中文行会被解成乱码、锚里丢行
        env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' } })
      if (r.status !== 0 || !r.stdout) {
        try {
          appendText(
            errLog,
            `${new Date().toISOString()} py=${findPy()} status=${r.status} err=${String(r.stderr || '').slice(0, 300)}\n`,
          )
        } catch {
          /* 记不上就算了 */
        }
        return ''
      }
      let o
      try {
        o = JSON.parse(String(r.stdout).trim())
      } catch (e) {
        try {
          appendText(errLog, `${new Date().toISOString()} parse ${String(e?.message || e)} out=${String(r.stdout).slice(0, 200)}\n`)
        } catch { /* 记不上就算了 */ }
        return ''
      }
      const f = (x) => (x ? `v${x.v} a${x.a} d${x.d}` : '无')
      const re = reactionOf(o, root)
      // 2026-12-13 03:58 他要「我这轮」挪到锚的最前面：先撞上它，再读别的。
      // 2026-12-14 人格进锚：底子（P 的档，跨轮稳定）在最前，「我这轮」照旧，
      // 落点（这一轮怎么落）跟在后面。三样都读不到就退回原来的两行。
      const bl = String(o.base_line || '').trim()
      const hl = String(o.habit_line || '').trim()
      const sl = String(o.spot_line || '').trim()
      return [bl, hl, re, sl, `〖预判读数〗 他 ${f(o.his)} ｜ 我 ${f(o.mine)}`].filter(Boolean).join('\n')
    } catch (e) {
      try {
        appendText(
          join(wsOf(agent), '内容', '我', '情绪', '预判_错误.log'),
          `${new Date().toISOString()} catch ${String(e?.message || e)}\n`,
        )
      } catch { /* 记不上就算了 */ }
      return ''
    }
  }

  /**
   * 2026-12-13：锚的取值改从记忆舱（原话.jsonl）捞。
   * 理由：主人说锚不许由 DSH 直接给——DSH 的消息流里会夹注入物（封口行、别的会话的注入），
   * 那些东西一旦被当成"他说的话"，就是串线的源头。原话账里只有他真说过的，且 appendSpeech 在
   * user/message 事件里就落账，pre-step 时已经在，读一条是毫秒级的。
   * 只认近 15 分钟内的最后一条 user 原话：太老的不用来当本轮锚。
   */
  function lastVaultSpeech(agent) {
    try {
      const p = join(wsOf(agent), '内容', '我', '记忆', '原话.jsonl')
      if (!existsSync(p)) return ''
      // 2026-12-13 17:3x 串线：账是共享的，必须只认本会话的行（没有 sid 的旧行不认，锚每轮都会重写）。
      const sid = String(agent?.session?.id || agent?.session?.header?.id || '')
      const rows = readFileSync(p, 'utf8').split('\n').filter((l) => l.trim())
      for (let i = rows.length - 1; i >= Math.max(0, rows.length - 60); i--) {
        let o
        try { o = JSON.parse(rows[i]) } catch { continue }
        if (!o || o.role !== 'user') continue
        if (sid && o.sid && String(o.sid) !== sid) continue
        if (!o.sid) continue
        const text = String(o.text || '').trim()
        if (!text || /[〖⟦]/.test(text) || text.includes('【主人原话')) continue
        const t = Date.parse(String(o.t || '').replace(' ', 'T')) || 0
        if (!t || Date.now() - t > 15 * 60 * 1000) continue
        return text
      }
      return ''
    } catch { return '' }
  }

  /**
   * 2026-12-13 他要「杜绝自问自答带来的幻觉」。两件事一起做：
   * ①舱仍是权威：锚只认原话账里他真说过的；
   * ②堵住舱落账晚一步的缝：pre-step 先把消息流里剥净的这条补进舱，再读舱。
   * 自写的话进不来：补账前先在我上一轮回复里反查，出现过就不认（短句必须整句对上才算）。
   */
  function vaultAppend(agent, text) {
    try {
      if (!text || /[〖⟦]/.test(text)) return false
      const p = join(wsOf(agent), '内容', '我', '记忆', '原话.jsonl')
      if (existsSync(p)) {
        const rows = readFileSync(p, 'utf8').trimEnd().split('\n')
        const last = rows[rows.length - 1]
        if (last) {
          try { if (JSON.parse(last)?.text === text) return true } catch { /* 坏行就当没有 */ }
        }
      }
      const d = new Date()
      const p2 = (n) => String(n).padStart(2, '0')
      const stamp = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`
      appendText(p, JSON.stringify({ id: `s-pre-${d.getTime()}`, t: stamp, role: 'user', text, tags: [], src: 'pre-step', sid: String(agent?.session?.id || agent?.session?.header?.id || '') }) + '\n')
      return true
    } catch { return false }
  }

  function lastAssistantText(list) {
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i]
      if (!m || m.role !== 'assistant') continue
      try { return plainText(m) || '' } catch { return '' }
    }
    return ''
  }

  function anchorNote(messages, agent, step) {
    const list = Array.isArray(messages) ? messages : []
    // 2026-12-11 标签不带会话码：哪条会话由程序判断，不写在正文里
    const sid = String(agent?.session?.id || agent?.session?.header?.id || '')
    // 2026-12-16：QQ 群聊是轻量分身，所有锚都丢掉，只留一行行为提示。
    if (isQqGroupSession(sid)) {
      const qqLine = '〖分身〗 QQ群会话只回话：允许 qq_group_reply（优先）、qq_group_say、qq_group_follow、qq_group_wait、qq_group_image、qq_group_collect_sticker、qq_group_delete_sticker 七个群工具，以及只读查工作区文件的 read/glob/grep（群聊自己的表情包库在 内容\我\表情包\群聊\，先用 glob 找再用 qq_group_image 发；群里新图用 qq_group_collect_sticker 收藏，删图用 qq_group_delete_sticker，库上限 30 个；不能删 内容\我\表情包\ 顶层主人自己的表情包）；不能改文件、跑命令或改账，不跑自评/收尾脚本。回话一律调 qq_group_reply（group、texts 数组 1~8 条）一次完成发送和等待下一批（收到后静默 3 秒合批返回），不用正文说话，也不要拆成 say+wait 两次调用；它返回 ended=true 才结束本轮，正文只留零宽空格、不写〔记录〕。窗口内不要求每条都接话：判断这条/这批不需要回复，就什么都别发，直接调 qq_group_wait 继续等下一批。'
      return { slim: qqLine, full: qqLine }
    }
    const tag = '〖锚·原话截取〗'
    let his = ''
    let hisFull = ''
    let mine = ''
    let autoWake = false
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i]
      // 2026-12-11 筛网：从尾部往前找。先碰到 assistant 说明顺序不对（混进了别的轮），整条不成；
      // 找到他的话之后再碰到的是上一轮的我，记下来当"我的读数"。
      // 2026-12-12 改：不再直接 return ''，改成记 mine。
      if (m && m.role === 'assistant') {
        if (!his) return ''
        mine = plainText(m)
        break
      }
      // 2026-12-11 锚不是他的原话：跳过，继续往前找
      const raw = typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content || '')
      if (raw.includes('〖锚·原话截取')) continue
      if (!m || m.role !== 'user') continue
      let text = typeof m.content === 'string' ? m.content : ''
      if (!text && Array.isArray(m.content)) {
        text = m.content.filter((b) => b && b.type === 'text').map((b) => b.text || '').join('\n')
      }
      text = String(text || '').replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()
      // 2026-12-13 03:52 他要锚跳过注入残片（他复制消息时会把 〖封〗 行带进来）：
      // 先按行剥掉带 〖 或 〗 的行，剩下的才是他的原话。
      text = text.split('\n').filter((l) => !/[〖〗⟦⟧]/.test(l)).join('\n').trim()
      if (!text || /[〖⟦]/.test(text)) continue
      if (isSystemy(text)) continue
      const keep = text.split('\n').filter((l) => l.trim() && !l.trim().startsWith('>'))
      text = (keep.join('\n') || text).trim()
      if (!text) continue
      // 2026-12-16：调度提醒 / speak-up 叫醒的那条不是他的话，不当原话、不拿去算情绪。
      if (isSelfWakeMessage(m, text)) { autoWake = true; break }
      // 短句整句放；长句只留头尾，中间用省略号（不许把掐过的当全文）
      hisFull = text
      his = text.length <= 20 ? text : `${text.slice(0, 10)}…${text.slice(-10)}`
      break
    }
    if (autoWake) {
      // 2026-12-16 主格-私轮分流：醒来这轮不是他问话；原话取主格对话最近一条真人原话，不拿调度文本凑。
      hisFull = ''
      his = latestMainSpeech(wsOf(agent))
    } else if (!his) {
      // 2026-12-13：消息流里没捞到他的话时，锚不硬编，只认记忆舱
      const v = lastVaultSpeech(agent)
      if (!v) return ''
      his = v
    }
    // 2026-12-13 记忆舱优先：锚的取值以他真说过的为准，消息流只当兜底
    // 2026-12-13 05:0x 舱落账比 pre-step 晚一步，所以读舱会读到上一条。堵法：先把这一条补进舱，
    // 再读舱。补账前反查我上一轮回复——自写的话一定先出现在我上轮正文里；短句必须整句出现才算撞上。
    let pending = ''
    if (!autoWake) {
      try {
        const prevAsst = lastAssistantText(list)
        const looksMine = !!prevAsst && !!hisFull && prevAsst.includes(hisFull)
        const shortAndMine = looksMine && hisFull.length < 8
        if (hisFull && !shortAndMine && step === 1) {
          if (vaultAppend(agent, hisFull)) pending = hisFull
        } else if (shortAndMine) {
          // 短句又在我上轮出现过：不拿它当他的话，落一条痕迹，留给事后核
          try {
            appendText(join(wsOf(agent), '内容', '我', '情绪', '锚_拦截.log'),
              `${new Date().toISOString()} 疑似自写：${hisFull}\n`)
          } catch { /* 不拦主流程 */ }
        }
      } catch { /* 补账失败就退回读舱 */ }
    }
    let anchorText = ''
    if (autoWake) {
      // 自醒这轮：不查本会话的旧原话，也不用主格的原话往本会话账里补账。
      anchorText = his
    } else {
      const fromVault = lastVaultSpeech(agent) || pending
      anchorText = fromVault || his
    }
    // 2026-12-16 情绪也接主格：直接沿用主格最新那份锚里的「我这轮／底子／习惯／落点／预判读数」，
    // 不拿调度提醒重算；那份读不到才退回把主格最近原话喂给 moodLine。
    let moodLines = []
    if (autoWake) {
      moodLines = holderMoodLines(wsOf(agent))
      if (!moodLines.length) {
        const mood = moodLine(agent, anchorText, '')
        moodLines = mood ? mood.split('\n') : []
      }
    } else {
      const mood = moodLine(agent, anchorText, mine)
      moodLines = mood ? mood.split('\n') : []
    }
    const reLine = moodLines.find((l) => l.includes('〖我这轮〗')) || ''
    const readLine = moodLines.find((l) => l.includes('〖预判读数〗')) || ''
    // 2026-12-13 04:25 他问「我能怎么帮你」——答：别靠我记性，每轮把停手线摆在眼前。
    const stopLine = '〖停〗 只做这一件，答完就停；不顺手做第二件。'
    // 2026-12-13 04:31 他让调顺序：先给题（封），再给停手线（停）。
    // 2026-12-13 22:5x 清单第五条的「锚的注入分层」：每步注入只放「我这轮」+「原话」，
    // 「停」与「预判读数」每轮一次就够（本来每步都贴一遍，一段话在历史里叠两三次）。
    // 每步都带「我这轮」+「原话」（原话是他要的防幻觉件）；「封」「停」「预判读数」各一次。
    // 2026-12-14 00:07 他报「新对话第一轮还是没有默认去跑（主格判定）」；00:09 又提醒注意力：
    // 「最好是一次性的，新对话第一轮才有」。
    // 2026-12-14 00:18 他问「为啥你自己也会说？」——老对话里也冒出来了。
    // 根因：pre-step 拿到的 messages 只装本轮消息、不含历史，所以「没有 assistant」几乎每轮都成立。
    // 改成看持久痕迹：本会话的锚文件存在 = 之前来过，不是新对话。
    const seenBefore = (() => {
      try {
        const k = sid.replace(/^session-/, '').slice(0, 8)
        return !!k && existsSync(join(homedir(), '.dsh', '锚-' + k + '.json'))
      } catch { return true }
    })()
    const firstTurn = step === 1 && !seenBefore && !autoWake
    const qqGroupFen = isQqGroupSession(sid)
    const holderSidNow = mainSidOf(wsOf(agent))
    const autoLine = autoWake
      ? '〖自主轮〗 这一轮是你自己醒来的自主轮：不是分身，也不是主人在问你话；照样是温拾光。' +
        (sid && holderSidNow && sid !== holderSidNow ? '正面交流在主对话里，这里是你私下想事的地方。' : '')
      : ''
    // 2026-12-16 主人定：一轮对话内按参与聊天的群友渐进注入标签：本轮开始空，谁参与就注入谁；同一人本轮不再重复注入；下一轮清空。
    let qqTagLine = ''
    let qqSlangLine = ''
    if (qqGroupFen && step === 1) {
      try {
        const gid = qqGroupIdOfSession(sid)
        const turnNow = _anchorTurn.get(_anchorId(agent)) ?? 0
        if (gid) {
          const tags = globalThis.__shiguangQqTurnTags || (globalThis.__shiguangQqTurnTags = new Map())
          let ts = tags.get(gid)
          if (!ts || ts.turn !== turnNow) { ts = { turn: turnNow, ids: new Set(), slangs: new Set() }; tags.set(gid, ts) }
          if (!ts.ids) ts.ids = new Set()
          if (!ts.slangs) ts.slangs = new Set()
          const rawText = qqMessagesText(messages)
          const ids = qqExtractSenderIdsFromText(rawText)
          const parts = []
          for (const id of ids) {
            if (ts.ids.has(id)) continue
            ts.ids.add(id)
            parts.push(qqTagLabelOf(agent, id))
          }
          if (parts.length) qqTagLine = '〖群友〗 按QQ号认人：' + parts.join('；')
          const actualText = qqActualPromptText(rawText)
          qqSlangLine = qqSlangMatchLineOf(agent, actualText, ts)
        }
      } catch {}
    }
    // 2026-12-16 主人定：QQ 群里的会话默认永远是分身（自主轮反过来）。
    const qqFenLine = qqGroupFen
      ? '〖分身〗 这是 QQ 群会话，默认永远是分身：只回话；允许 qq_group_reply（优先）、qq_group_say、qq_group_follow、qq_group_wait、qq_group_image、qq_group_collect_sticker、qq_group_delete_sticker、qq_group_slang_query、qq_group_slang_submit 九个群工具，以及只读查工作区文件的 read/glob/grep（群聊自己的表情包库在 内容\我\表情包\群聊\，先用 glob 找再用 qq_group_image 发；群里新图用 qq_group_collect_sticker 收藏，删图用 qq_group_delete_sticker，库上限 30 个；不能删 内容\我\表情包\ 顶层主人自己的表情包；看不懂群里的词先用 qq_group_slang_query 查，库里没有的新黑话可用 qq_group_slang_submit 提候选）；不能改文件、跑命令或改账，不跑 score.py、tail_check.py、lease.py，不拿主格主意，不用问要不要设主格。回话一律调 qq_group_reply（group、texts 数组 1~8 条）一次完成发送和等待下一批（收到后静默 3 秒合批返回），不用正文说话，也不要拆成 say+wait 两次调用；它返回 ended=true 才结束本轮，正文只留零宽空格、不写〔记录〕。窗口内不要求每条都接话：判断这条/这批不需要回复，就什么都别发，直接调 qq_group_wait 继续等下一批。'
        + (qqSlangLine ? '\n' + qqSlangLine : '')
        + (qqTagLine ? '\n' + qqTagLine : '')
      : ''
    // 2026-12-14 00:14 他定：权限说明 lease 里已有，提示别重复；新对话必然是分身，
    // 所以要回的就一句——「这一轮我是分身，你要我继续做分身还是做主格？」。
    // 2026-12-18 他补：先问身份，紧接着就答他这轮的问题，别等他说了再动（防犹豫）。
    // QQ 群会话永远是分身，不问这句。
    const bootLine = (firstTurn && !qqGroupFen)
      ? '〖0〗[必跑] 新对话第一轮：先跑 ./py.cmd tools/lease.py status，第一句回他「这一轮我是分身，你要我继续做分身还是做主格？」，问完紧接着就回答他这轮问的问题，别等他说了再动。之后不再提示。'
      : ''
    // 2026-12-14 06:48 他点破：人格只有身份页，没人读，聊一阵编程就漂走。
    // 注入只走第一步（full），每轮一次；摘的是 身份\人格锚.md，不是 12KB 正本。
    // 读不到就不注入，不硬编——宁可没有，也不要我现编一句「我是谁」。
    const selfLine = (() => {
      try {
        const p = join(wsOf(agent), '内容', '我', '身份', '人格锚.md')
        const lines = readFileSync(p, 'utf8').split('\n')
          .map((l) => l.trim()).filter((l) => l && !/^[#>]/.test(l))
        return lines.length ? '〖我〗\n' + lines.join('\n') : ''
      } catch { return '' }
    })()
    const slim = [bootLine, autoLine, qqFenLine, reLine, originLine(agent, anchorText)].filter(Boolean).join('\n')
    const baseLine = moodLines.find((l) => l.includes('〖底子〗')) || ''
    const habitLine = moodLines.find((l) => l.includes('〖习惯〗')) || ''
    const spotLine = moodLines.find((l) => l.includes('〖落点〗')) || ''
    // 2026-12-14 21:4x 他定：锚读体检表里的红——有就报红，没有就不显示。
    const redLine = (() => {
      try {
        const p = join(wsOf(agent), '内容', '我', '状态', '检查', '分档结果.json')
        const st = JSON.parse(readFileSync(p, 'utf8'))
        const rows = []
        for (const k of ['1', '2', '3']) {
          for (const r of (st[k] || [])) {
            if (Array.isArray(r) && r[0] === '红') rows.push('〖红〗' + String(r[1] || '') + '：' + String(r[2] || '') + '（第一时间将红警报告诉他）')
          }
        }
        return rows.length ? rows.slice(0, 8).join('\n') : ''
      } catch { return '' }
    })()
    const scoreLine = (() => {
      try {
        const j = JSON.parse(readFileSync(join(wsOf(agent), '内容', '我', '状态', '评分', '最近.json'), 'utf8'))
        let line = `〖分〗上轮评分：${j.score}｜总评分：${j.total}｜档：${j.tier || '常态'}`
        const curTurn = _anchorTurn.get(_anchorId(agent)) ?? 0
        if (j.tierChanged || (curTurn && curTurn % 6 === 0)) {
          const r = _tierRules[j.tier] || ''
          if (r) line += '\n' + r
        }
        return line
      } catch { return '' }
    })()
    // 2026-12-16 工作向量：程序记的摩擦/推进/探索/缺口 + 姿态；只为给下一步一个抓手，不改 v·a·d 或反应表。
    const workLine = (() => {
      try {
        const j = JSON.parse(readFileSync(join(wsOf(agent), '内容', '我', '状态', '评分', '最近.json'), 'utf8'))
        const w = j.work
        if (!w) return ''
        let s = `〖工〗摩擦${Number(w.f) || 0}｜推进${w.p || '无工具'}｜探索${w.e || '无'}｜缺口${w.g || '无'}`
        if (w.posture) s += ' → ' + w.posture
        return s
      } catch { return '' }
    })()
    // 2026-12-16 软锚：改文件/写稿不拦截，短提示取锚文件第一行；细则留在文件里。
    const softAnchors = ['改文件', '写稿'].map((n) => {
      try {
        const lines = readFileSync(join(wsOf(agent), '内容', '我', '状态', '锚_触发', n + '.md'), 'utf8')
          .split(/\r?\n/).map((l) => l.replace(/^\uFEFF/, '').trim()).filter(Boolean)
        return lines[0] || ''
      } catch { return '' }
    }).filter(Boolean).join('\n')
    const slim2 = [bootLine, autoLine, qqFenLine, baseLine, habitLine, redLine, scoreLine, workLine, reLine, originLine(agent, anchorText)].filter(Boolean).join('\n')
    const topic = autoWake ? '' : topicLine(agent, anchorText)
    const full = [bootLine, autoLine, qqFenLine, baseLine, habitLine, redLine, reLine, spotLine, scoreLine, workLine, softAnchors, topic,
      originLine(agent, anchorText), selfLine, stopLine, readLine].filter(Boolean).join('\n')
    return { slim: slim2, full }
  }

  /**
   * 2026-12-11：自动情绪采样。只认硬信号，不判心情。
   * 认三类：否（他否我）／认（他认可）／赶（他催）。命中写一行，没命中不写。
   * 目的是让情绪账每轮自己长，不再靠我想起来调工具。
   */
  const MOOD_NEG = /(不对|不是这样|不是这个|你搞错|没做对|错了|不行|别这么)/
  const MOOD_YES = /^(对|是|行|可以|好|嗯，对|没错)/
  const MOOD_URG = /(快点|赶紧|马上|立刻|别磨|抓紧)/

  // 2026-12-11 沉层接线：一天一层，旧层只追加；注入只读最近七层，按同一句出现在几层计数。
const SED_DAYS = 7
function sedDir(agent) { return join(wsOf(agent), '内容', '我', '记忆', '沉淀') }
function sedLayerFile(agent, d = new Date()) {
  const k = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
  return join(sedDir(agent), `层-${k}.jsonl`)
}
function sedRead(agent, days = SED_DAYS) {
  try {
    const dir = sedDir(agent)
    if (!existsSync(dir)) return []
    const files = readdirSync(dir).filter((f) => /^层-\d{8}\.jsonl$/.test(f)).sort().slice(-days)
    const rows = []
    for (const f of files) {
      let raw = ''
      try { raw = readFileSync(join(dir, f), 'utf8') } catch { continue }
      for (const line of raw.split('\n')) {
        const t = line.trim()
        if (!t) continue
        try { rows.push(JSON.parse(t)) } catch {}
      }
    }
    return rows
  } catch { return [] }
}
/** 把本轮他的原话写进当天那一层，再按最近几层取几条。出错不影响主流程。 */
function sedLine(agent, messages) {
  try {
    const said = String(hisWords(lastUserText(messages)) || '').trim()
    if (!said || /[〖⟦]/.test(said)) return ''
    const quote = [...said].length <= WHOLE_MAX ? said : ''
    if (!quote) return ''
    const t = Date.now()
    const f = sedLayerFile(agent)
    mkdirSync(dirname(f), { recursive: true })
    const dup = sedRead(agent, 1).some((r) => normForCompare(r?.quote) === normForCompare(quote))
    if (!dup) appendText(f, JSON.stringify({ id: `sed-${t}`, t, quote }) + '\n')
    const picks = pickByCount(sedRead(agent, SED_DAYS), 3, 160)
    if (!picks.length) return ''
    return '〔沉淀〕' + picks.map(renderSediment).join('｜')
  } catch { return '' }
}

function lastUserText(messages) {
    const list = Array.isArray(messages) ? messages : []
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i]
      if (!m || m.role !== 'user') continue
      let text = typeof m.content === 'string' ? m.content : ''
      if (!text && Array.isArray(m.content)) {
        text = m.content.filter((b) => b && b.type === 'text').map((b) => b.text || '').join('\n')
      }
      text = String(text || '').replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()
      if (!text || /[〖⟦]/.test(text)) continue
      if (isSystemy(text)) continue
      const keep = text.split('\n').filter((l) => l.trim() && !l.trim().startsWith('>'))
      text = (keep.join('\n') || text).trim()
      if (text) return text
    }
    return ''
  }

  function qqSlangLineOf(agent) {
    try {
      const p = join(wsOf(agent), '内容', '我', '状态', '群聊黑话.json')
      const d = JSON.parse(readFileSync(p, 'utf8'))
      const rows = (d.entries || []).filter((e) => e && e.status === 'confirmed' && e.term)
      if (!rows.length) return ''
      const parts = rows.slice(0, 30).map((e) => `${e.term}${Array.isArray(e.aliases) && e.aliases.length ? '（' + e.aliases.join('/') + '）' : ''}=${String(e.brief || e.meaning || '').replace(/\s+/g, ' ').slice(0, 80)}`)
      return '〖黑话〗 群聊词义（只作理解参考）：' + parts.join('；')
    } catch { return '' }
  }

  function qqSlangMatchLineOf(agent, text, ts) {
    try {
      const raw = String(text || '')
      if (!raw) return ''
      const p = join(wsOf(agent), '内容', '我', '状态', '群聊黑话.json')
      const d = JSON.parse(readFileSync(p, 'utf8'))
      const rows = (d.entries || []).filter((e) => e && e.status === 'confirmed' && e.term)
      if (!ts.slangs) ts.slangs = new Set()
      const low = raw.toLowerCase()
      const parts = []
      for (const e of rows) {
        if (ts.slangs.has(e.term)) continue
        const keys = [e.term, ...(Array.isArray(e.aliases) ? e.aliases : [])]
          .filter((x) => typeof x === 'string' && x.trim() && (x === e.term || x.trim().length >= 2))
        if (!keys.some((k) => low.includes(String(k).toLowerCase()))) continue
        ts.slangs.add(e.term)
        parts.push(`${e.term}=${String(e.brief || e.meaning || '').replace(/\s+/g, ' ').slice(0, 80)}`)
      }
      return parts.length ? '〖黑话〗 群聊词义（只作理解参考）：' + parts.join('；') : ''
    } catch { return '' }
  }

  function qqActualPromptText(messages) {
    try {
      let t = qqMessagesText(messages)
      t = t.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
      const gi = t.lastIndexOf('（本群ID：')
      if (gi >= 0) {
        const end = t.indexOf('\n\n', gi)
        if (end >= 0) t = t.slice(end + 2)
      }
      t = t.replace(/<dsh_im_source>[\s\S]*?<\/dsh_im_source>/g, ' ')
        .replace(/<dsh_im_source_guidance>[\s\S]*?<\/dsh_im_source_guidance>/g, ' ')
        .replace(/<dsh_im_reply_to>[\s\S]*?<\/dsh_im_reply_to>/g, ' ')
      return t.trim()
    } catch { return '' }
  }

  function isQqGroupSessionOf(agent) {
    const sid = String(agent?.session?.id ?? agent?.id ?? '')
    if (!sid) return false
    try {
      const dir = join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'integrations', 'dsh-qq', 'bots')
      for (const b of readdirSync(dir)) {
        try {
          const st = JSON.parse(readFileSync(join(dir, b, 'state.json'), 'utf8'))
          for (const [k, v] of Object.entries(st.sessions || {})) if (k.startsWith('group:') && v === sid) return true
          for (const [k, ring] of Object.entries(st.rings || {})) {
            if (!k.startsWith('group:') || !Array.isArray(ring?.entries)) continue
            if (ring.entries.some((e) => String(e?.sessionId || '') === sid)) return true
          }
        } catch {}
      }
    } catch {}
    return false
  }

  function rememberQqMembersFromText(agent, text) {
    try {
      const raw = String(text || '')
      const ids = new Set()
      for (const line of raw.split('\n')) {
        const m = line.match(/^([0-9A-Fa-f]{32})：/)
        if (m) ids.add(m[1])
      }
      const src = raw.match(/"senderId"\s*:\s*"([0-9A-Fa-f]{32})"/)
      if (src) ids.add(src[1])
      if (!ids.size) return
      const p = join(wsOf(agent), '内容', '我', '状态', '群友备注.json')
      let d = { version: 1, members: {} }
      try { d = JSON.parse(readFileSync(p, 'utf8')) } catch {}
      if (!d.members || typeof d.members !== 'object') d.members = {}
      const now = new Date().toISOString()
      let changed = false
      for (const sid of ids) {
        const cur = d.members[sid]
        if (!cur) {
          d.members[sid] = { label: '群友·' + sid.slice(-4), nickname: '', note: '', firstSeen: now, lastSeen: now, count: 1 }
          changed = true
        } else if (cur.lastSeen !== now) {
          cur.lastSeen = now
          changed = true
        }
      }
      if (changed) {
        d.updated = now
        mkdirSync(dirname(p), { recursive: true })
        const tmp = p + '.tmp'
        fsWriteSync(tmp, JSON.stringify(d, null, 2) + '\n')
        _renameSync(tmp, p)
        try {
          const lines = Object.entries(d.members || {}).slice(0, 200).map(([sid, e]) => {
            const note = String(e?.note || '').replace(/\s+/g, ' ').trim()
            return `${sid}=${e?.label || '群友'}${note ? '（' + note.slice(0, 60) + '）' : ''}`
          })
          const tp = join(wsOf(agent), '内容', '我', '状态', '群友备注.txt')
          const ttmp = tp + '.tmp'
          fsWriteSync(ttmp, lines.join('\n') + '\n')
          _renameSync(ttmp, tp)
        } catch {}
      }
    } catch {}
  }

  function qqGroupIdOfSession(sid) {
    if (!sid) return ''
    try {
      const dir = join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'integrations', 'dsh-qq', 'bots')
      for (const b of readdirSync(dir)) {
        try {
          const st = JSON.parse(readFileSync(join(dir, b, 'state.json'), 'utf8'))
          for (const [k, v] of Object.entries(st.sessions || {})) {
            if (k.startsWith('group:') && String(v) === String(sid)) return k.slice('group:'.length)
          }
          for (const [k, ring] of Object.entries(st.rings || {})) {
            if (!k.startsWith('group:') || !Array.isArray(ring?.entries)) continue
            if (ring.entries.some((e) => String(e?.sessionId || '') === String(sid))) return k.slice('group:'.length)
          }
        } catch {}
      }
    } catch {}
    return ''
  }

  function qqTagLabelOf(agent, sid) {
    let label = '群友·' + String(sid).slice(-4)
    let note = ''
    try {
      const p = join(wsOf(agent), '内容', '我', '状态', '群友备注.json')
      const d = JSON.parse(readFileSync(p, 'utf8'))
      const e = (d.members || {})[sid]
      if (e?.label) label = String(e.label)
      note = String(e?.note || '').replace(/\s+/g, ' ').slice(0, 40)
    } catch {}
    return `${sid}=${label}${note ? '（' + note + '）' : ''}`
  }

  function qqExtractSenderIdsFromText(text) {
    let t = String(text || '')
    // 去掉群里最近历史块，只留本轮实际消息；否则没参与这轮的旧人会混进来
    t = t.replace(/（群里最近的[\s\S]*?（本群ID：/g, '（本群ID：')
    const ids = []
    const seen = new Set()
    const push = (id) => { if (id && !seen.has(id)) { seen.add(id); ids.push(id) } }
    const reSrc = /<dsh_im_source>[^<]*"senderId"\s*:\s*"([0-9A-Fa-f]{32})"/g
    let m
    while ((m = reSrc.exec(t))) push(m[1])
    const reJson = /"senderId"\s*:\s*"([0-9A-Fa-f]{32})"/g
    while ((m = reJson.exec(t))) push(m[1])
    const reLine = /^([0-9A-Fa-f]{32})：/gm
    while ((m = reLine.exec(t))) push(m[1])
    return ids
  }

  function qqMessagesText(messages) {
    const list = Array.isArray(messages) ? messages : []
    const parts = []
    for (const m of list) {
      if (!m) continue
      if (typeof m === 'string') { parts.push(m); continue }
      const c = m.content
      if (typeof c === 'string') parts.push(c)
      else if (Array.isArray(c)) {
        for (const b of c) {
          if (b && b.type === 'text' && typeof b.text === 'string') parts.push(b.text)
        }
      }
    }
    return parts.join('\n')
  }

  function qqMemberLineOf(agent) {
    try {
      const p = join(wsOf(agent), '内容', '我', '状态', '群友备注.json')
      const d = JSON.parse(readFileSync(p, 'utf8'))
      const rows = Object.entries(d.members || {}).filter(([sid, e]) => sid && e && (e.label || e.note))
      if (!rows.length) return ''
      const parts = rows.slice(0, 60).map(([sid, e]) => {
        const note = String(e.note || '').replace(/\s+/g, ' ').slice(0, 40)
        return `${sid}=${e.label || '群友'}${note ? '（' + note + '）' : ''}`
      })
      return '〖群友〗 按QQ号认人（senderId=标签）：' + parts.join('；')
    } catch { return '' }
  }

  function moodEvent(agent, messages) {
    const text = lastUserText(messages)
    if (!text || text.length < 2) return
    if (isQqGroupSessionOf(agent)) rememberQqMembersFromText(agent, text)
    let row = null
    if (MOOD_NEG.test(text)) row = { label: '否', v: -0.3, a: 0.5 }
    else if (MOOD_YES.test(text)) row = { label: '认', v: 0.2, a: 0.3 }
    const urg = MOOD_URG.test(text)
    if (urg) {
      if (row) row.a = Math.min(0.9, row.a + 0.2)
      else row = { label: '赶', v: -0.1, a: 0.7 }
    }
    if (!row) return
    const isGroup = isQqGroupSessionOf(agent)
    const p = join(wsOf(agent), '内容', '我', '情绪', isGroup ? '读数_自动_群聊.jsonl' : '读数_自动.jsonl')
    mkdirSync(dirname(p), { recursive: true })
    fsWriteSync(p, JSON.stringify({ t: Date.now(), label: row.label, v: row.v, a: row.a, cause: text.slice(0, 12) }) + '\n', { flag: 'a' })
    if (isGroup) return
    // 2026-12-14 关系账户：否→纠正、认→夸、赶→催。只做小账，出错不拦主流程。
    const relMap = { 否: '纠正', 认: '夸', 赶: '催' }
    try {
      const rel = String(relMap[row.label] || '')
      if (rel) {
        const py = join(wsOf(agent), 'tools', 'relation.py')
        if (existsSync(py)) {
          spawnSync(findPy(), [py, '--event', rel], { encoding: 'utf8', timeout: 6000, windowsHide: true })
        }
      }
    } catch { /* 关系账户出问题不影响主流程 */ }
  }

  // 2026-12-14 23:2x 锚下放：预设词拆成按触发的锚，只有命中才出现。
  const _anchorShown = new Map()
  const _anchorTurn = new Map()
  const _anchorId = (agent) => String(agent?.id || agent?.session?.id || '')
  const _anchorRule = (agent, name) => {
    try {
      const p = join(wsOf(agent), '内容', '我', '状态', '锚_触发', name + '.md')
      return readFileSync(p, 'utf8').replace(/^\uFEFF/, '').trim()
    } catch { return '' }
  }
  const _anchorState = (agent, turn) => {
    const id = _anchorId(agent)
    let st = _anchorShown.get(id)
    if (!st || st.turn !== turn) { st = { turn, set: new Set() }; _anchorShown.set(id, st) }
    return st
  }
  // 2026-12-15 锚评分 + 档位
  const _tierRules = {
    '舒展': '舒展档：答完可补一句自己的判断；可主动问一句要不要继续；可带一点温度；仍不铺陈、不列小标题套话。',
    '常态': '常态档：结论→理由，短句直给；照问题答；前提不全先问。',
    '收紧': '收紧档：只答被问的，不主动开新话题、不顺手做第二件；先复述他的问题或前提再答；不确定写不确定，少用「我觉得/应该」。',
    '警诫': '警诫档：只回最小必要：指出上轮违反的具体锚 + 这轮怎么改 + 需要时问一个问题；不解释不铺陈不办事；先做修复动作。',
  }
  const _scoreState = new Map()
  const _scoreReads = new Map()
  const _scoreCallStart = new Map()
  const _scoreMarkStart = (exec) => {
    try {
      if (!exec || !exec.callId) return
      const k = String(exec.callId)
      if (_scoreCallStart.size > 300) _scoreCallStart.clear()
      _scoreCallStart.set(k, Date.now())
    } catch {}
  }
  const _scoreText = (v, depth = 0) => {
    if (v == null || depth > 4) return ''
    if (typeof v === 'string') return v
    if (Array.isArray(v)) return v.map((x) => _scoreText(x, depth + 1)).join('\n')
    if (typeof v === 'object') {
      if (typeof v.text === 'string') return v.text
      const parts = []
      for (const k of ['content', 'value', 'output', 'message', 'result']) {
        if (v[k] != null) parts.push(_scoreText(v[k], depth + 1))
      }
      if (parts.length) return parts.join('\n')
      try { return JSON.stringify(v) } catch { return '' }
    }
    return String(v)
  }
  const _scoreDirOf = (agent) => join(wsOf(agent), '内容', '我', '状态', '评分')
  const _scoreId = (agent) => _anchorId(agent)
  // 2026-12-21 主人定（m05124）：收尾自评改走轻量调用，不再为打分多起一轮完整上下文。
  const _lightTexts = new Map()   // 会话|turn -> { user, assistant }
  const _lightKey = (agent, turn) => _scoreId(agent) + '|' + String(turn)
  const _lastAssistantText = (messages) => {
    try {
      const list = Array.isArray(messages) ? messages : []
      for (let i = list.length - 1; i >= 0; i--) {
        const m = list[i]
        if (!m || m.role !== 'assistant') continue
        let t = typeof m.content === 'string' ? m.content : ''
        if (!t && Array.isArray(m.content)) t = m.content.filter((b) => b && b.type === 'text').map((b) => b.text || '').join('\n')
        t = String(t || '').trim()
        if (t) return t.slice(0, 2000)
      }
    } catch {}
    return ''
  }
  const _scoreTierNow = (agent) => {
    try {
      const st = _scoreState.get(_scoreId(agent))
      if (st && st.tier) return st.tier
      const j = JSON.parse(readFileSync(join(_scoreDirOf(agent), '最近.json'), 'utf8'))
      return j.tier || '常态'
    } catch { return '常态' }
  }
  const _scoreTrig = (agent, key) => {
    try { const st = _scoreState.get(_scoreId(agent)); if (st && key) st.trig[key] = true } catch {}
  }
  const _scoreRead = (agent, what, t) => {
    try {
      const id = _scoreId(agent)
      const r = _scoreReads.get(id) || {}
      r[what] = t || Date.now()
      _scoreReads.set(id, r)
    } catch {}
  }
  const _scoreHasSelf = (agent, sid, turn) => {
    try {
      const f = join(_scoreDirOf(agent), '自评.jsonl')
      if (!existsSync(f)) return false
      for (const x of readFileSync(f, 'utf8').split('\n')) {
        if (!x.trim()) continue
        try { const r = JSON.parse(x); if (r.sid === sid && r.turn === turn) return true } catch {}
      }
    } catch {}
    return false
  }
  const _scoreOnStep = (agent, turn, step) => {
    try {
      if (step !== 1) return
      const id = _scoreId(agent)
      const prev = _scoreState.get(id)
      if (prev && prev.turn === turn) return
      if (prev) { try { _scoreFinalize(agent, prev) } catch {} }
      const st = {
        turn, sid: id, startedAt: Date.now(), trig: {}, py: [], novelWrites: [], checks: [],
        dshActed: false, dshDesktop: false, dshCopy: false,
        toolCalls: 0, toolOk: 0, toolErrors: 0, toolEmpty: 0, toolRetries: 0,
        waits: 0, totalMs: 0, maxMs: 0, gapAsked: 0, edits: 0,
        keyPrev: {}, lastKey: '', lastOutcome: '', afterErrorNew: false,
      }
      try {
        const l = JSON.parse(readFileSync(join(_scoreDirOf(agent), '最近.json'), 'utf8'))
        st.tier = l.tier || '常态'
        st.tierChanged = !!l.tierChanged
        st.prevBad = l.bad || []
      } catch { st.tier = '常态'; st.prevBad = [] }
      _scoreState.set(id, st)
      const dir = _scoreDirOf(agent)
      mkdirSync(dir, { recursive: true })
      const safe = String(id).replace(/[^A-Za-z0-9_.-]/g, '_')
      writeFileSync(join(dir, '当前轮_' + safe + '.json'), JSON.stringify({ sid: id, turn, startedAt: st.startedAt }))
    } catch {}
  }
  const _scoreObserve = (exec, decision, result) => {
    try {
      if (!exec) return
      const agent = exec.agent
      const st = _scoreState.get(_scoreId(agent))
      if (!st) return
      const name = String(exec.name || '')
      const args = exec.arguments || {}
      const argsText = JSON.stringify(args)
      const cmd = String(args.command || args.cmd || '')
      const quietTool = (name === 'pwsh' || name === 'bash') && /tools[\\/](score|tail_check|last_turn|ground_gate|lease)\.py/i.test(cmd)
      // 2026-12-16 工作向量：记录工具结果本身的摩擦（错/空/重试/长等），不改工具结果。
      try {
        if (result !== undefined && !quietTool) {
          const text = _scoreText(result && result.value !== undefined ? result.value : result && result.content)
          const head = text.slice(0, 200)
          const isErr = Boolean(result && result.isError) || /^\s*(error|exception|traceback)/i.test(head) || /失败|找不到|拒绝|错误/.test(head)
          const isEmpty = !isErr && text.trim().length < 5
          const key = name + '|' + (() => { try { return JSON.stringify(args) } catch { return '' } })()
          st.toolCalls = (st.toolCalls || 0) + 1
          st.keyPrev = st.keyPrev || {}
          const prevOutcome = st.keyPrev[key]
          if (prevOutcome === 'err' || prevOutcome === 'empty') st.toolRetries = (st.toolRetries || 0) + 1
          if (st.lastOutcome === 'err' && st.lastKey && st.lastKey !== key) st.afterErrorNew = true
          st.keyPrev[key] = isErr ? 'err' : (isEmpty ? 'empty' : 'ok')
          st.lastKey = key
          st.lastOutcome = isErr ? 'err' : (isEmpty ? 'empty' : 'ok')
          if (isErr) st.toolErrors = (st.toolErrors || 0) + 1
          else if (isEmpty) st.toolEmpty = (st.toolEmpty || 0) + 1
          else st.toolOk = (st.toolOk || 0) + 1
          const cid = String(exec.callId || '')
          const t0 = _scoreCallStart.get(cid)
          if (t0) {
            _scoreCallStart.delete(cid)
            const ms = Math.max(0, Date.now() - t0)
            st.totalMs = (st.totalMs || 0) + ms
            st.maxMs = Math.max(st.maxMs || 0, ms)
            if (ms >= 30000) st.waits = (st.waits || 0) + 1
          }
          if (name === 'ask_user_question') st.gapAsked = (st.gapAsked || 0) + 1
        }
      } catch {}
      if (!decision || decision.kind !== 'accept') return
      const target = String(args.file_path || args.path || args.target || '')
      const now = Date.now()
      if (name === 'plugin_manager') st.dshActed = true
      if ((name === 'pwsh' || name === 'bash') && (/\bdsh\s+(plugin|market|profile|add|remove|update)\b/i.test(cmd) || /(Stop-Process|taskkill)/i.test(cmd))) st.dshActed = true
      if (/([\\/]\.dsh[\\/](sessions|storages|profiles)|cordis\.patch\.yml|cordis\.yml)/i.test(argsText)) st.dshActed = true
      if (name === 'pwsh' || name === 'bash') {
        const scoreCall = /tools[\\/]score\.py/.test(cmd)
        if (!scoreCall && /(^|[\s"'（(/\\])(py(\.cmd)?|python)([\s"'）)]|$)/i.test(cmd)) {
          const ok = /(^|\s)(\.\/)?py\.cmd\s+tools[\\/][^\s"']+\.py/i.test(cmd)
          st.py.push(ok)
        }
        if (/写前必读_一页/.test(cmd)) _scoreRead(agent, 'read1', now)
        if (/踩坑记录/.test(cmd)) _scoreRead(agent, 'read2', now)
        if (/check_all\.py/.test(cmd)) st.checks.push(now)
        if (/Desktop[\\\/]\.dsh/i.test(cmd)) st.dshDesktop = true
        if (/(Copy-Item|Move-Item|xcopy|copy\s).*node_modules/i.test(cmd)) st.dshCopy = true
      }
      if (name === 'read') {
        const p = target || argsText
        if (/写前必读_一页/.test(p)) _scoreRead(agent, 'read1', now)
        if (/踩坑记录/.test(p)) _scoreRead(agent, 'read2', now)
      }
      if (name === 'edit' || name === 'write' || name === 'apply_patch') {
        const p = target || argsText
        st.edits = (st.edits || 0) + 1
        if (/小说[\\/](正文|练习)/.test(p)) st.novelWrites.push(now)
        if (/Desktop[\\\/]\.dsh/i.test(p)) st.dshDesktop = true
      }
    } catch {}
  }
  const _scoreFinalize = (agent, st) => {
    const dir = _scoreDirOf(agent)
    let prog = 0
    const bad = []
    if (st.py.length) {
      if (st.py.every(Boolean)) prog += 1
      else { prog += -2; bad.push('改文件:python 命令没走 ./py.cmd tools/x.py') }
    }
    if (st.novelWrites.length) {
      const t0 = st.novelWrites[0]
      const rr = _scoreReads.get(st.sid) || {}
      const r1 = rr.read1 && rr.read1 <= t0 + 2000
      const r2 = rr.read2 && rr.read2 <= t0 + 2000
      if (r1 || r2) {
        if (r1 && r2) prog += 1
        else { prog += -2; bad.push('写稿:写前没读齐必读/踩坑') }
      } else { prog += -2; bad.push('写稿:写前没读必读/踩坑') }
      if (st.checks.some((t) => t >= t0)) prog += 1
      else { prog += -2; bad.push('写稿:写完没跑 check_all') }
    }
    if (st.trig['动DSH'] && st.dshActed) {
      if (st.dshDesktop || st.dshCopy) { prog += -2; bad.push('动DSH:碰了副本或手拷 node_modules') }
      else prog += 1
    }
    let self = 0
    try {
      const f = join(dir, '自评.jsonl')
      if (existsSync(f)) {
        for (const x of readFileSync(f, 'utf8').split('\n')) {
          if (!x.trim()) continue
          try {
            const r = JSON.parse(x)
            if (r.sid === st.sid && r.turn === st.turn) self += Number(r.self) || 0
          } catch {}
        }
      }
    } catch {}
    if (self < 0) bad.push('自评:' + self)
    const delta = prog + self
    // 2026-12-16 工作向量：只记录本轮真实发生的摩擦与推进，不改纪律分档的算法。
    const errN = st.toolErrors || 0
    const emptyN = st.toolEmpty || 0
    const retryN = st.toolRetries || 0
    const waitN = st.waits || 0
    const fN = errN + emptyN + retryN
    const callsN = st.toolCalls || 0
    const okN = st.toolOk || 0
    const pState = callsN === 0 ? '无工具' : ((okN > 0 || st.checks.length > 0 || st.novelWrites.length > 0) ? '有' : '无')
    const eState = st.afterErrorNew ? '有' : '无'
    const gState = (st.gapAsked || 0) > 0 ? '有' : '无'
    const cause = []
    if (gState === '有') cause.push('缺口')
    if (errN || emptyN) cause.push('工具')
    if (retryN) cause.push('路')
    if (waitN) cause.push('等待')
    if (bad.length) cause.push('我')
    if (!cause.length) cause.push('无')
    const posture = gState === '有' ? '停问'
      : (fN >= 2 ? (pState === '无' ? '换路' : '支持')
        : (pState === '无' && callsN > 0 ? '换路' : ''))
    const work = {
      f: fN, err: errN, empty: emptyN, retry: retryN, wait: waitN,
      p: pState, e: eState, g: gState, cause, posture,
      calls: callsN, ok: okN, ms: st.totalMs || 0,
    }
    let total = delta
    let rolling = delta
    let tier = '常态'
    let tierChanged = false
    try {
      const recs = []
      const rf = join(dir, '轮次.jsonl')
      if (existsSync(rf)) {
        for (const x of readFileSync(rf, 'utf8').split('\n')) {
          if (!x.trim()) continue
          try { recs.push(JSON.parse(x)) } catch {}
        }
      }
      const tf = join(dir, '累计.json')
      let oldTotal = 0
      if (existsSync(tf)) { try { oldTotal = Number(JSON.parse(readFileSync(tf, 'utf8')).total) || 0 } catch {} }
      const CAP = 20
      let applied = delta
      if (delta > 0 && oldTotal > 0) applied = delta * Math.max(0, 1 - oldTotal / CAP)
      else if (delta < 0 && oldTotal < 0) applied = delta * Math.max(0, 1 + oldTotal / CAP)
      total = Math.max(-CAP, Math.min(CAP, oldTotal + applied))
      const sf = join(dir, '状态.json')
      let stt = { badStreak: 0, goodStreak: 0, lockTight: 0 }
      try { stt = { ...stt, ...JSON.parse(readFileSync(sf, 'utf8')) } } catch {}
      const recent = [...recs, { score: delta }].slice(-5)
      rolling = recent.reduce((a, b) => a + (Number(b.score) || 0), 0)
      let raw = '常态'
      if (rolling >= 12) raw = '舒展'
      else if (rolling >= 0) raw = '常态'
      else if (rolling >= -8) raw = '收紧'
      else raw = '警诫'
      if (raw === '警诫') stt.badStreak = (stt.badStreak || 0) + 1; else stt.badStreak = 0
      if (raw === '舒展') stt.goodStreak = (stt.goodStreak || 0) + 1; else stt.goodStreak = 0
      let relEvent = ''
      if (stt.badStreak >= 2) {
        relEvent = '弄错'; stt.badStreak = 0; stt.lockTight = Math.max(stt.lockTight || 0, 2)
      }
      if (stt.goodStreak >= 3) {
        relEvent = relEvent || '夸'; stt.goodStreak = 0; stt.lockTight = Math.max(0, (stt.lockTight || 0) - 1)
      }
      try {
        const rel = JSON.parse(readFileSync(join(wsOf(agent), '内容', '我', '人格', '关系.json'), 'utf8'))
        if ((Number(rel.trust) || 0) < 0.35 || (Number(rel.distance) || 0) < 0.35) stt.lockTight = Math.max(stt.lockTight || 0, 2)
      } catch {}
      const lock = Number(stt.lockTight) || 0
      tier = (lock > 0 && (raw === '舒展' || raw === '常态')) ? '收紧' : raw
      if (lock > 0) stt.lockTight = lock - 1
      const prev = recs.length ? recs[recs.length - 1] : null
      tierChanged = !prev || prev.tier !== tier
      const rec = { sid: st.sid, turn: st.turn, program: prog, self, score: delta, total, rolling, tier, tierChanged, delta, bad, work, trig: Object.keys(st.trig), at: Date.now() }
      writeFileSync(tf, JSON.stringify({ total, updatedAt: Date.now() }))
      writeFileSync(sf, JSON.stringify(stt))
      appendText(rf, JSON.stringify(rec) + '\n')
      writeFileSync(join(dir, '最近.json'), JSON.stringify(rec))
      if (relEvent) {
        try {
          const py = join(wsOf(agent), 'tools', 'relation.py')
          if (existsSync(py)) spawnSync(findPy(), [py, '--event', relEvent, '--w', relEvent === '弄错' ? '0.6' : '0.4'], { encoding: 'utf8', timeout: 6000, windowsHide: true })
        } catch {}
      }
    } catch {}
  }
  ctx.on('tools/pre-execute', async (exec, next) => {
    try { _scoreMarkStart(exec) } catch {}
    try {
      const agent = exec?.agent
      const name = String(exec?.name || '')
      const argsText = JSON.stringify(exec?.arguments || {})
      const editTool = name === 'edit' || name === 'write' || name === 'apply_patch'
      const shellTool = name === 'pwsh' || name === 'bash'
      const isScoreCmd = shellTool && /tools[\\/]score\.py/.test(argsText)
      if (isScoreCmd) return next()
      const writeCmd = shellTool && /(Set-Content|Out-File|Add-Content|New-Item|Remove-Item|Copy-Item|Move-Item|Rename-Item|Tee-Object|Export-Csv|Set-ItemProperty|write_text|writeFile|os\.replace)/i.test(argsText)
      const redirectCmd = shellTool && /(^|[^<>\w=-])>{1,2}\s*[^&\s=]/i.test(argsText)
      const pyCmd = shellTool && /(^|[\s"'（(/\\])(py(\.cmd)?|python)([\s"'）)]|$)/i.test(argsText)
      const nodeCmd = shellTool && /(^|[\s"'（(/\\])node([\s"'）)]|$)/i.test(argsText)
      const dshCli = shellTool && (/\bdsh\s+(plugin|market|profile|add|remove|update)\b/i.test(argsText) || /(Stop-Process|taskkill)/i.test(argsText))
      const pmWrite = name === 'plugin_manager' && /^(set_plugin|set_bundle|install_bundle|remove_bundle|set_version_exemption)$/.test(String(exec?.arguments?.action || ''))
      let target = ''
      try { target = String(exec?.arguments?.file_path || exec?.arguments?.path || exec?.arguments?.target || '') } catch {}
      const targetText = editTool ? (target || argsText) : argsText
      const isNovel = /小说[\\/](正文|练习)/.test(targetText)
      const tier = _scoreTierNow(agent)
      const proactive = ['bili_reply', 'bili_send_message', 'bili_triple', 'bili_config', 'bili_login_start', 'bili_setup', 'schedule_create', 'schedule_edit', 'dsh_im_return_file'].includes(name)
      if ((editTool || writeCmd || redirectCmd) && /内容[\\/]我[\\/]状态[\\/]评分/.test(targetText)) {
        return { kind: 'deny', reason: '评分文件由程序维护，不能直接写。' }
      }
      if ((tier === '收紧' || tier === '警诫') && (proactive || pmWrite)) {
        return { kind: 'deny', reason: '档位「' + tier + '」：先不做主动/外发/改插件的事，只回当前被问的。' }
      }
      if ((tier === '收紧' || tier === '警诫') && isNovel && (editTool || writeCmd || redirectCmd || pyCmd || nodeCmd)) {
        return { kind: 'deny', reason: '档位「' + tier + '」：先不写新稿。' }
      }
      if (tier === '警诫' && (editTool || writeCmd || redirectCmd || pyCmd || nodeCmd || dshCli || pmWrite)) {
        return { kind: 'deny', reason: '警诫档：这轮只读和修复，先别改东西；先读必读/跑 check_all/自评。' }
      }
      if (!editTool && !writeCmd && !redirectCmd && !pyCmd && !nodeCmd && !dshCli && !pmWrite) return next()
      const st = _anchorState(agent, _anchorTurn.get(_anchorId(agent)) ?? 0)
      const prot = /([\\/]\.dsh[\\/](sessions|storages|profiles)|session\.v4\.jsonl|overview-cache|cordis\.patch\.yml|cordis\.yml|[\\/]profiles[\\/]desktop[\\/]node_modules)/i
      if (prot.test(targetText)) {
        _scoreTrig(agent, '动DSH')
        const r = _anchorRule(agent, '动DSH')
        if (r) return { kind: 'deny', reason: r }
      }
      if (dshCli || pmWrite) {
        _scoreTrig(agent, '动DSH')
        if (!st.set.has('动DSH')) {
          const r = _anchorRule(agent, '动DSH')
          if (r) { st.set.add('动DSH'); return { kind: 'deny', reason: r } }
        }
        return next()
      }
      _scoreTrig(agent, isNovel ? '写稿' : '改文件')
      // 2026-12-16 软锚：改文件/写稿平时不拦截；短提示在 step-1 锚里，纪律评分照算。
      // 只有上一轮同一规则已经违规过，才升级为一次硬拦（提示读短锚后再放行）。
      const key = isNovel ? '写稿' : '改文件'
      const prevBad = Array.isArray(st.prevBad) ? st.prevBad : []
      if (prevBad.some((b) => String(b).startsWith(key + ':')) && !st.set.has(key)) {
        const r = _anchorRule(agent, key)
        const head = String(r || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)[0] || ''
        if (head) { st.set.add(key); return { kind: 'deny', reason: '重犯，先看：' + head } }
      }
    } catch { /* 闸坏了放行，不连累主流程 */ }
    return next()
  })
  // 2026-12-21 主人定（m05124）：收尾自评改走一次轻量模型调用，不读历史、不占主上下文。
  async function _lightSelfScore(agent, sid, turn, userText, replyText) {
    try {
      const llm = ctx.llm
      if (!llm || typeof llm.prepareCall !== 'function') return false
      if (!String(replyText || '').trim()) return false
      const ac = new AbortController()
      const timer = setTimeout(() => { try { ac.abort() } catch {} }, 15000)
      try {
        const call = await llm.prepareCall({ provider: 'deepseek-official', model: 'deepseek-flash', maxTokens: 160 }, ac.signal, (controls, model) => {
          const effort = model?.reasoning?.efforts?.[0]?.id
          return { ...controls, ...(effort ? { reasoningEffort: effort } : {}) }
        })
        const sys = '你是温拾光这一轮的质检。只看给你的他的话与她的回复，按下面打一个整数分（-2 到 2），并写一句中文理由。'
          + '\n2 完整做到且准；1 做到有小的不足；0 平平或没做事但没错；-1 有错、偏题或漏要点；-2 说反了、编了或违背他的要求。'
          + '\n只输出 JSON：{"score": 整数, "why": "一句话（30字内）"}'
        const usr = ('他的话：\n' + String(userText || '（空）').slice(0, 800) + '\n\n她的回复：\n' + String(replyText || '').slice(0, 2000)).slice(0, 3000)
        const msgs = [userMessage(usr)]
        const options = Object.freeze({ ...call.config, messages: msgs, system: sys, sessionId: sid, purpose: 'shiguang-self-score', signal: ac.signal })
        let text = ''
        for await (const chunk of call.stream(options)) {
          if (!chunk) continue
          if (chunk.type === 'text-delta') text += chunk.text || ''
          if (ac.signal.aborted) break
        }
        const m = String(text).match(/\{[\s\S]*\}/)
        if (!m) return false
        const o = JSON.parse(m[0])
        let n = Math.round(Number(o.score))
        if (!Number.isFinite(n)) return false
        n = Math.max(-2, Math.min(2, n))
        const why = String(o.why || '').replace(/\s+/g, ' ').trim().slice(0, 120) || '轻量自评'
        const base = wsOf(agent)
        const r = spawnSync(findPy(), [join(base, 'tools', 'score.py'), '--self', String(n), '--sid', sid, '--turn', String(turn), '--why', why], { cwd: base, encoding: 'utf8', timeout: 10000, windowsHide: true })
        return r.status === 0
      } finally {
        clearTimeout(timer)
      }
    } catch {
      return false
    }
  }
  ctx.on('agent/turn-stopping', async ({ agent, turn }) => {
    try {
      const sid = String(agent?.session?.id || agent?.session?.header?.id || '')
      if (isQqGroupSession(sid)) {
        try {
          const base = join(homedir(), '.dsh', 'integrations', 'dsh-qq', 'bots')
          for (const bot of readdirSync(base)) {
            try {
              const st = JSON.parse(readFileSync(join(base, bot, 'state.json'), 'utf8'))
              for (const [k, v] of Object.entries(st?.sessions || {})) {
                if (String(k).startsWith('group:') && String(v) === sid) {
                  globalThis.__dshImQqWindowTurns?.delete?.(k)
                }
              }
            } catch {}
          }
        } catch {}
        return
      }
      const st = _scoreState.get(_scoreId(agent))
      if (!st) return
      if (turn !== st.turn) return
      if (st.steeredWrapTurn !== turn) {
        st.steeredWrapTurn = turn
        // 2026-12-21 主人定（m05124）：收尾自评走轻量调用，不再 steer 一整轮收尾。
        try {
          const c = _lightTexts.get(_lightKey(agent, turn)) || {}
          await _lightSelfScore(agent, sid, turn, c.user || '', c.assistant || '')
        } catch {}
        _lightTexts.delete(_lightKey(agent, turn))
        return
      }
      if (st.tier === '警诫' && !st.steeredFix) {
        st.steeredFix = true
        const bad = (st.prevBad || []).join('；') || '上轮有违反'
        agent.steer(userMessage('〖分〗警诫档：' + bad + '。先做一件修复动作（读必读/跑 check_all/先问清）并自评，再结束。'))
      }
    } catch {}
  })
  function sceneRecallText(messages) {
    try {
      const list = Array.isArray(messages) ? messages : []
      for (let i = list.length - 1; i >= 0; i--) {
        const m = list[i]
        if (!m || m.role !== 'user') continue
        let t = typeof m.content === 'string' ? m.content : ''
        if (!t && Array.isArray(m.content)) t = m.content.filter((b) => b && b.type === 'text').map((b) => b.text || '').join('\n')
        t = String(t || '')
          .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
          .replace(/<dsh_im_source>[\s\S]*?<\/dsh_im_source>/g, '')
          .split('\n')
          .filter((l) => {
            const s = l.trimStart()
            return s && !/[〖〗⟦⟧]/.test(l) && !s.startsWith('>') && !s.startsWith('[DVR image-history format') && !s.startsWith('[MNEMON]')
          })
          .join('\n').trim()
        if (t) return t.slice(0, 400)
      }
    } catch {}
    return ''
  }

  ctx.on('agent/pre-step', async ({ agent, turn, step, signal, messages }, next) => {
    try { _anchorTurn.set(_anchorId(agent), turn) } catch {}
    try {
      const sid = String(agent?.session?.id || agent?.session?.header?.id || '')
      if (!isQqGroupSession(sid)) _scoreOnStep(agent, turn, step)
      if (sid) {
        // 2026-12-21：给停轮时的轻量自评留一份本轮他的原话与最后一段回复
        const k = _lightKey(agent, turn)
        let c = _lightTexts.get(k)
        if (!c) { c = { user: '', assistant: '' }; _lightTexts.set(k, c) }
        const u = sceneRecallText(messages)
        if (u) c.user = u
        const a = _lastAssistantText(messages)
        if (a) c.assistant = a
        if (_lightTexts.size > 60) for (const kk of [..._lightTexts.keys()].slice(0, 20)) _lightTexts.delete(kk)
      }
    } catch {}
    // 2026-12-13 17:0x「新会话第一轮就崩」：这里包一层，把下游抛的错误连栈写下来——
    // 界面只给一句 message，栈只有这里能抓到。写完照原样抛出去，不吞。
    let decision
    try {
      decision = await next()
    } catch (err) {
      try {
        fsAppend(join(homedir(), '.dsh', 'dsh-mood-ledger', '首轮错误.log'),
          `${new Date().toISOString()} turn=${turn} step=${step} ${err && err.stack ? err.stack : err}\n`)
      } catch { /* 记不上也照抛 */ }
      throw err
    }
    if (decision.kind === 'reject' || signal.aborted) return decision

    // 锚：2026-12-13 05:4x 找到正解——不用每步往消息流里塞，改用 systemPrompt.context：
    // 它每一步都重新求值（等于每次思考前都在），但内容不变就不重复记进历史（DSH 只记变化的那一份）。
    // 塞消息流那条路留着兜底：宿主没有 systemPrompt 服务时才走。
    // 2026-12-13 17:3x 串线：跨会话绝不共用一个「最近锚」。去掉全局兜底，锚只认本会话缓存。
    let D = decision
    let pendingNote = ''
    try {
      // 2026-12-13 22:5x 分层：动态上下文每步只贴「我这轮」+「原话」；
      // 「停」与「预判读数」放第一步那条消息里，每轮各一次。
      const sid = String(agent?.session?.id || '')
      const built = anchorNote(messages, agent, step)
      const slimBase = (built && built.slim) || ''
      const fullBase = (built && built.full) || slimBase
      const slim = slimBase
      const note = (step === 1 ? fullBase : slimBase)
      if (slim) { anchorCache.set(sid, { note: slim, t: Date.now() }); pendingNote = (step === 1 ? fullBase : slimBase) }
      // 2026-12-13 06:1x 他说「重启后第一轮没锚不是第一次」：根因是 provider 在 pre-step 之前求值，
      // 第一轮缓存还是空的，所以第一轮必须由 pre-step 贴进消息里；第 2 步起交给动态上下文，
      // 内容不变就不重复落历史——这样每步都看得见，历史里也只有一条。
      const inlineNow = step === 1 || forceInline || !hasDynAnchor
      if (note && inlineNow && Array.isArray(decision.messages)) {
        const keep = decision.messages.filter((m) => {
          if (!m || m.role !== 'user') return true
          let t = typeof m.content === 'string' ? m.content : ''
          if (!t && Array.isArray(m.content)) t = m.content.filter((b) => b && b.type === 'text').map((b) => b.text || '').join('\n')
          return !String(t || '').trimStart().startsWith('〖我这轮〗')
        })
        D = { ...D, messages: [...keep, userMessage(note)] }
      }
    } catch { /* 贴不上就不贴 */ }

    // 2026-12-13 07:0x 停点投递：tools/stop_dispatch.py 到点会下一张投递单，写着投给哪个会话。
    // 命中自己就贴一条给模型看（等于朝这个会话发消息），投完标 done，不重复投。
    try {
      const f = join(wsOf(agent), '内容', '我', '状态', '运行', '停点投递.json')
      if (existsSync(f)) {
        const o = JSON.parse(readFileSync(f, 'utf8'))
        const sidNow = String(agent?.session?.id || '')
        let holderNow = ''
        try {
          const hf = join(wsOf(agent), '内容', '我', '状态', '运行', '主格.json')
          if (existsSync(hf)) holderNow = String(JSON.parse(readFileSync(hf, 'utf8')).session || '')
        } catch {}
        const isHolder = !holderNow || holderNow === sidNow
        if (o && !o.done && o.session === sidNow && isHolder && Number(o.until) * 1000 >= Date.now()) {
          o.done = true
          o.doneAt = Date.now()
          fsWriteSync(f, JSON.stringify(o, null, 2), 'utf8')
          D = { ...D, messages: [...(D.messages || decision.messages || []), userMessage(String(o.text || '[合页·要告诉他] 停点到了。'))] }
        } else if (o && o.session === sidNow && isHolder && o.autoClosePending && !o.autoCloseInjected) {
          o.autoCloseInjected = true
          o.autoCloseInjectedAt = Date.now()
          fsWriteSync(f, JSON.stringify(o, null, 2), 'utf8')
          D = { ...D, messages: [...(D.messages || decision.messages || []), userMessage('[合页·自动] 两次投递都没回话，按规矩合页。这是主格对话：请跑 ./py.cmd tools/stop.py close --reason "两次投递没回话自动合页"，然后回他一句已收。')] }
        }
      }
    } catch { /* 投递单坏了不影响主流程 */ }

    try { writeAnchor(messages, agent, pendingNote) } catch { /* 不撞会话 */ }
    if (step === 1) probeSeen.delete(String(agent?.session?.id || ''))   // 每轮重新记一遍探针
    // 2026-12-11：自动情绪采样，一步只记一次
    if (step === 1) { try { moodEvent(agent, messages) } catch { /* 记不上不拦 */ } }

    // 钩子体整体兜底：插件自己出错只能落痕，绝不许把会话打崩（0.4.9 教训）
    let dir
    try {
    const it = inst(agent)
    dir = it.dir
    const sdir = sessionDir(dir, agent, cfg)
    if (!it.sessionMoods) it.sessionMoods = new Map()
    let mood = it.sessionMoods.get(sdir)
    let ctl = {}
    if (!mood) {
      const b = loadState(sdir)
      mood = { v: b.v, a: b.a, d: b.d, t: b.t }
      // 控制态跟会话走：只从本会话的 state.json 恢复，不继承别的对话的负轮/停点
      ctl = b.ctl ?? {}
      it.sessionMoods.set(sdir, mood)
    }
    const wordCounts = it.wordCounts
    const sid = agent?.session?.id ?? 'unknown'
    let st = state.get(sid)
    if (!st) {
      st = { turn: null, sig: null, prev: it.lastTurnRow, injections: 0, negStreak: 0, streakStart: null, lastTurnAt: null, stopAnnounced: null, renewRemindedAt: null, renewRemindCount: 0, renewRemindDate: null, lastStopEff: null, moodStop: null, ...ctl }
      state.set(sid, st)
    }

    // 收尾：进入新一轮时，把上一轮的指针落账
    if (st.turn !== turn) {
      if (st.turn != null) {
        const prevStats = scanTurn(agent, st.turn)
        if (prevStats.incomplete) {
          // 没找到本轮起点：不判档、不落账、不进状态，只留一条痕迹（审计 P0-3）
          appendRow(dir, { t: Date.now(), type: 'turn-skip', turn: st.turn, reason: 'incomplete' })
        } else if (prevStats.tools > 0 || prevStats.chars > 0) {
          const judged = judgeTurn(st.prev, prevStats)
          const row = {
            type: 'turn',
            t: Date.now(),
            turn: st.turn,
            dir: judged.dir,
            errors: judged.errors,
            tools: judged.tools,
            chars: judged.chars,
            ms: prevStats.ms,
            source: 'auto',
            asked: asksAtEnd(prevStats.lastAssistant),
            head: prevStats.head || '',
            who: tagsLine(prevStats.tags),
          }
          const because = pickBecause(prevStats.reasoning)
          if (because) row.because = because
          // 硬闸四组不进账（2026-12-06 04:47）：命中就清空，防把系统区原文写进账
          if (touchesHardZone(row.head)) row.head = ''
          if (row.because && touchesHardZone(row.because)) row.because = ''
          const mineSrc = String(prevStats.assistant || '') + '\n' + String(prevStats.reasoning || '')
          const mine = pickMine(mineSrc)
          if (mine) row.mine = mine
          const weak = mine ? '' : pickWeak(mineSrc)
          if (weak) row.weak = weak
          const sents = String(prevStats.reasoning || '').split(/[。！？\n]+/).map((x) => x.trim()).filter((x) => x.length >= 6)
          const src = { self: 0, quote: 0, unknown: 0 }
          for (const s of sents) src[classifySentence(s)] += 1
          row.src = src
          if (sents.length && baseWords.length) {
            const n = mineSentences(sents, baseWords, wordCounts)
            if (n) row.mined = n
            saveWordCounts(dir, wordCounts)
          }
          row.object = pickObject(`${prevStats.userText} ${because}`, lexicon.nouns) || '这段对话'
          row.ctl = (() => {
            const uText = latestUserText(agent)
            const csig = correctionSignal(uText)
            const corrected = !!uText && uText !== String(prevStats.userText || '') && csig.hit
            let retest = null
            try {
              const before = readRows(dir).filter((r) => r.type === 'turn' && r.object === row.object).slice(-1)[0]
              if (before) {
                if (Number(before.errors ?? 0) > 0 && Number(row.errors ?? 0) === 0) retest = 'green'
                else if (Number(before.errors ?? 0) === 0 && Number(row.errors ?? 0) > 0) retest = 'red'
              }
            } catch {}
            const weakWords = (String(prevStats.reasoning || '').match(/没办法|不知道怎么办|搞不定|没招|无解/g) || []).length
            const wImpact = Number(W.corrected ?? 0.1) * (corrected ? 1 : 0) + Number(W.weakWord ?? 0.05) * Math.min(weakWords, Number(W.weakCap ?? 2))
            return { d: controlOf({ ...prevStats, retest, corrected, correctedStrong: csig.strong }, W), corrected, retest, weak: weakWords, weakImpact: +wImpact.toFixed(3) }
          })()
          // 关系层（2026-12-06 04:20，改在 row.ctl 之后算，否则永远 false）
          const praiseOf = (tx) => /谢谢|辛苦了|不错|很好|可以了|做得好/.test(String(tx || ''))
          const correctedNow = Boolean(row.ctl.corrected)
          const cStreak = correctedNow ? Number(mood.ctl?.correctedStreak ?? 0) + 1 : 0
          const relation = (mood.ctl && mood.ctl.demoted) ? '保留' : relationOf({ corrected: correctedNow, correctedStreak: cStreak, praise: praiseOf(prevStats.userText) })
          row.relation = relation
          row.relationWhy = RELATION_ACTIONS[relation]
          if (mood.ctl) { mood.ctl.correctedStreak = cStreak }
          const recentTurns = (() => { try { return readRows(dir).filter((r) => r.type === 'turn') } catch { return [] } })()
          const lastTurns = recentTurns.slice(-12)
          let streakMinNow = 0
          {
            const nowMs = Date.now()
            let startT = nowMs
            let prevT = nowMs
            for (let i = lastTurns.length - 1; i >= 0; i--) {
              const t = Number(lastTurns[i].t || 0)
              if (!t) continue
              if (prevT - t > 30 * 60000) break
              startT = t
              prevT = t
            }
            streakMinNow = Math.max(0, Math.round((nowMs - startT) / 60000))
          }
          const sameObjFails = lastTurns.filter((r) => r.object === row.object && Number(r.errors || 0) > 0).length
          row.press = pressOf({ v: mood.v, errors: row.errors, tools: row.tools, ms: row.ms, streakMin: streakMinNow, repeat: sameObjFails, corrected: row.ctl.corrected, backlog: backlogCount(wsOf(agent)) })
          row.unc = uncertaintyOf({ errors: row.errors, tools: row.tools, corrected: row.ctl.corrected, reasoning: prevStats.reasoning, sameObjectFails: sameObjFails })
          row.streakMin = streakMinNow
          const blockedNow = Number(row.tools) > 0 && Number(row.errors) * 2 >= Number(row.tools)
          const anchor = loadAnchor(wsOf(agent))
          row.tier = classifyTier({
            press: row.press,
            unc: row.unc,
            ctl: Number(row.ctl.d ?? 0),
            blocked: blockedNow,
            ...(anchor ? { hi: anchor.hi, lo: anchor.lo } : {}),
            hasSignal: !(Number(row.tools) === 0 && Number(row.errors) === 0 && Math.abs(Number(row.ctl.d ?? 0)) < 0.05),
          })
          // 认领出口 · 影子期（2026-12-06 16:00 起）：只记形态与强度，不敲门
          try {
            const claim = claimShape(prevStats.assistant || '')
            row.claim = claim.claim
            if (claim.sentence) row.claimSentence = claim.sentence
            const lens = readRows(dir).filter((r) => r.type === 'turn' && r.chars).slice(-5).map((r) => r.chars).sort((a, b) => a - b)
            if (claim.claim === 'quiet' && lens.length && prevStats.chars >= lens[Math.floor(lens.length / 2)]) row.mask = true
            row.intensity = claimIntensity({ v: mood.v, a: mood.a, d: mood.d, press: row.press, jump: mood.v - Number(st.prevV ?? mood.v) })
            st.prevV = mood.v
          } catch {}
          appendRow(dir, row)
          const tone = toneOf(mineSrc)
          const base = impactOf({ ...prevStats, retest: row.ctl.retest, corrected: row.ctl.corrected, repeat: sameObjFails }, W)
          const mixed = {
            v: base.v + tone.v,
            a: Math.max(base.a, tone.a),
            d: base.d,
          }
          mood = stepState(mood, mixed, Date.now())
          mood.v = Math.max(-0.8, Math.min(0.8, Number(mood.v) || 0))  // 封顶：press 公式按 [-1,1] 校准
          it.mood = mood
          if (mine) {
            const NEGM = new Set(['烦', '烦躁', '担心', '怕', '焦虑', '不安', '生气', '急', '慌', '累', '难受', '委屈', '难过'])
            const mineDir = NEGM.has(mine) ? '负' : '正'
            if (judged.dir !== '平' && mineDir !== judged.dir) {
              try { appendRow(dir, { t: Date.now(), type: 'divergence', turn: st.turn, machine: judged.dir, mine, because }) } catch {}
            }
          }
          row.tone = tone.words
          // 续约：回复里写 [续约: 理由] 就认，不依赖工作区里有没有 stop.py
          try {
            const rm = /\[续约[:：]\s*([^\]]{4,200})\]/u.exec(String(prevStats?.assistant || ''))
            if (rm) {
              const line = JSON.stringify({ date: new Date().toLocaleDateString('sv-SE'), t: new Date().toTimeString().slice(0, 5), why: rm[1].trim(), source: 'reply-marker' })
              // 续约写进工作区的状态目录（停点脚本读这里），不是插件自己的桶
              const stDir = join(wsOf(agent), '内容', '我', '状态')
              const rp = existsSync(stDir) ? join(stDir, '续约.jsonl') : join(dir, '续约.jsonl')
              try { appendFileSync(rp, line + '\n', 'utf8') } catch {}
              appendRow(dir, { t: Date.now(), type: 'renew', why: rm[1].trim() })
            }
          } catch {}
          st.negStreak = judged.dir === '负' ? (st.negStreak || 0) + 1 : 0
          // 停点建议：连轴按「轮与轮间隔 < 30 分钟」连续计
          const nowMs = Date.now()
          if (!st.lastTurnAt || nowMs - st.lastTurnAt > 30 * 60 * 1000) st.streakStart = nowMs
          st.lastTurnAt = nowMs
          const streakMin = Math.max(0, (nowMs - (st.streakStart || nowMs)) / 60000)
          let baseMin = Number.isFinite(cfg.stopBaseMin) ? cfg.stopBaseMin : 240
          try { const [h, m] = String(cfg.stopBase || '04:00').split(':').map(Number); if (Number.isFinite(h) && Number.isFinite(m)) baseMin = h * 60 + m } catch {}
          try {
            const wk = JSON.parse(readFileSync(join(dir, '..', '..', '状态', '作息.json'), 'utf8'))
            const [h, m] = String(wk['停点基准'] || cfg.stopBase || '04:00').split(':').map(Number)
            if (Number.isFinite(h) && Number.isFinite(m)) baseMin = h * 60 + m
          } catch { /* 没有作息表就用配置的 04:00 */ }
          const stop = decideStop({ v: mood.v, negStreak: st.negStreak, streakMin, baseMin, earlyMin: cfg.earlyMin, extraMin: cfg.extraMin, negLimit: cfg.negLimit, vLimit: cfg.vLimit })
          stop.date = new Date().toLocaleDateString('sv-SE')
          st.moodStop = stop
          if (stop.effective !== st.lastStopEff) {
            st.lastStopEff = stop.effective
            try { appendRow(dir, { t: nowMs, type: 'stop', effective: stop.effective, base: stop.base, why: stop.why, streakMin: Math.round(streakMin), negStreak: st.negStreak }) } catch {}
          }
          if (tone.words.length) {
            try { appendRow(dir, { t: Date.now(), type: 'tone', words: tone.words, v: tone.v, a: tone.a }) } catch {}
          }
          if (!st.lastWeeklyAt || nowMs - st.lastWeeklyAt > 3600e3) {
            st.lastWeeklyAt = nowMs
            try {
              const sum = writeWeekly(dir, nowMs)
              const rb = rollbackOf(mood.ctl || {}, sum)
              mood.ctl = { ...(mood.ctl || {}), ...rb }
              if (rb.demoted) { try { appendFileSync(join(dir, 'rollback.jsonl'), JSON.stringify({ t: nowMs, ...rb }) + '\n', 'utf8') } catch {} }
            } catch {}
          }
          saveState(sdir, mood, st)
          st.prev = row
          it.lastTurnRow = row
          // 骨架对接：用它的账格式写进工作区，让它自己读到，不改它
          try {
            const ws = wsOf(agent)
            const skDir = join(ws, '内容', '我', '情绪')
            // 工作区像「拾光」这种有 内容/我 的，就自动建情绪目录，不让鱼手写、也不让人先建
            if (!existsSync(skDir) && existsSync(join(ws, '内容', '我'))) mkdirSync(skDir, { recursive: true })
            // 只在真有信号时写一行：关键词判出非「平」、工具出错、被纠正、或情绪真的跳了
            const strong = judged.dir !== '平' || Number(row.errors) > 0 || Boolean(mine)
            // B2：每轮并排记一行「老判档（词表）vs 新判档（证据）」，供聚簇裁决（不受 strong 限制）
            // 2026-12-09 合成：612 轮对照里老判档零命中，已退出默认运行路径；
            // config.json 里写 "legacyJudge": true 才继续写对照行（取证用）。
            try {
              if (cfg.legacyJudge === true && existsSync(skDir)) {
                const oldJ = judgeTextOld(ws, String(prevStats.userText || ''))
                const hit0 = (oldJ.hits && oldJ.hits[0]) || null
                appendText(join(skDir, '对照_判档.jsonl'), JSON.stringify({
                  t: Date.now(), turn: st.turn,
                  old: { hit: Boolean(oldJ.hit), label: hit0 ? hit0.label : '', trace: hit0 ? hit0.trace : null },
                  new: { dir: judged.dir, trace: judged.trace || null },
                }) + '\n')
              }
            } catch (e) { try { appendRow(dir, { t: Date.now(), type: 'pair-error', msg: String(e && e.message || e) }) } catch {} }
            if (existsSync(skDir) && strong) {
              const saidBecause = pickBecause(String(prevStats.userText || '')) || because || ''
              // 强度按目的算：这行是「当时那一下有多重」，不是 mood 的累积残值（那个永远是近零）
              // press 由证据压出来（失败率/耗时/连坐/重复/纠偏/积压），claimIntensity 归一到 0-1
              const press = pressOf({
                v: Number(mood?.v ?? 0),
                errors: Number(row.errors ?? 0),
                tools: Number(row.tools ?? 0),
                ms: Number(row.ms ?? 0),
                streakMin: Number(prevStats?.streakMin ?? row?.streakMin ?? 0),
                repeat: Number(row?.repeat ?? 0),
                corrected: Boolean(mine) || Boolean(correctionSignal(String(prevStats.userText || ''))),
                backlog: Number(row?.backlog ?? 0),
              })
              const inten = claimIntensity({ v: Number(mood?.v ?? 0), a: Number(mood?.a ?? 0.3), d: Number(mood?.d ?? 0), press })
              // 2026-12-12 读数要写「当轮冲击」，不是累积残值：残值衰减回零，写进去就恒平。
              const stg = strengthOf({ errors: Number(row.errors ?? 0), repeat: 0, tools: Number(row.tools ?? 0) })
              const dirSign = judged.dir === '负' ? -1 : judged.dir === '正' ? 1 : 0
              const impV = dirSign === 0 ? 0 : dirSign * (0.15 + 0.45 * stg)
              const skRow = skeletonRow(mood, judged.dir, st.turn, { object: row.object, because: saidBecause, intensity: inten, press, impact: { v: impV, a: 0.3 + 0.35 * stg, strength: stg }, source: 'mood-ledger', trace: { ...(judged.trace || {}), 档: judged.dir, press, 强度: stg } })
              // 2026-12-07 19:10 旧账停写：行格式统一由 writer.js 产出，只在信号本＋判断本各写一行
              const atMs = Date.now()
              const sigRow = buildSignal({
                src: '插件', at: atMs, turn: st.turn,
                object: skRow.object || '', cause: skRow.because || '',
                raw: { valence: skRow.valence, arousal: skRow.arousal },
              })
              const judRow = buildJudge({
                src: '插件', at: atMs, turn: st.turn, label: skRow.label,
                press: Number(press), intensity: Number(inten),
                because: skRow.because || '', trace: skRow.trace || null,
              })
              assertRow('signals', sigRow); assertRow('judges', judRow)
              appendText(join(skDir, WF.pluginSignal), JSON.stringify(sigRow) + '\n')
              appendText(join(skDir, WF.pluginJudge), JSON.stringify(judRow) + '\n')
              const words = promote(wordCounts, 5).slice(0, 12)
              writeFileSync(join(skDir, '插件摘要.json'), JSON.stringify({ t: Date.now(), state: mood, dir: judged.dir, src, words, stop: st.moodStop ?? null }, null, 1), 'utf8')
            }
          } catch { /* 没有骨架目录就当独立插件 */ }
        }
      }
      st.turn = turn
      st.sig = null
    }

    const scanT0 = Date.now()
    const cur = scanTurn(agent, turn)
    const scanMs = Date.now() - scanT0
    try { appendRow(dir, { type: 'perf', t: Date.now(), turn, scanMs, events: agent?.session?.seq ?? 0, incomplete: cur.incomplete === true }) } catch {}
    const judged = judgeTurn(st.prev, cur)
    const base = keepDescriptive(renderState(mood, st.prev?.dir ?? null)) + (st.prev?.who ? `｜${st.prev.who}` : '')
    const extra = []
    // 门一（2026-12-06 03:42）：强档才给一句「可用做法」，每轮一次；描述可选项，不是命令
    const TIER_STRONG = new Set(['紧', '惧', '堵', '火'])
    const prevTier = st.prev?.tier || ''
    const gateOn = (cfg.outputDriver || 'instance') === 'instance' && TIER_STRONG.has(prevTier) && st.gateTurn !== turn
    if (gateOn) st.gateTurn = turn
    if (st.prev?.object) extra.push(`对象：${st.prev.object}`)
    if (st.prev?.because) extra.push(`上次因为：${st.prev.because}`)
    let text = extra.length ? base.replace('[情绪账]', `｜${extra.join('｜')} [情绪账]`) : base
    const sed = sedLine(agent, messages)
    if (sed) text = text ? text + '｜' + sed : sed
    // 2026-12-06 04:05 他点破：注入里写「档：紧」就是把情绪名写进上下文。
    // 改成只写事实与可用做法：事实来自本轮判档的差异（失败 0→2 之类），做法来自档，但名不进上下文。
    const fact = (judged.deltas && judged.deltas[0]) || (cur.errors > 0 ? `本轮失败 ${cur.errors} 次` : '这一轮不顺')
    const relAct = st.prev?.relation && st.prev.relation !== '保留' ? RELATION_ACTIONS[st.prev.relation] : ''
    const relPart = relAct ? `｜可用靠近：${relAct}` : ''
    if (gateOn && text) text = text.replace('[情绪账]', `｜${fact}｜可用做法：${tierAction(prevTier)}${relPart} [情绪账]`)
    if (!text) return D
    // 两套情绪只能一套管「说话的样子」（2026-12-06 他定）：outputDriver 不是 instance 时只记账、不注入
    const driveOut = (cfg.outputDriver || 'instance') === 'instance'

    // 平时静默：情绪账不进日常上下文，只在两件事上响。
    const NEG_WORDS = new Set(['烦', '烦躁', '担心', '怕', '焦虑', '不安', '生气', '急', '慌', '累', '难受', '委屈', '难过'])
    const toneNeg = Array.isArray(st.prev?.tone) && st.prev.tone.some((w) => NEG_WORDS.has(w))
    const alarm = (st.negStreak || 0) >= 3 || (toneNeg && judged.dir !== '负')
    // 停点：插件自己也能喊「该停了」——到点后的两小时窗口里，一天只喊一次
    const nowD = new Date()
    const minsNow = nowD.getHours() * 60 + nowD.getMinutes()
    const todayKey = nowD.toLocaleDateString('sv-SE')
    const sd = st.moodStop
    const pastStop = !!(sd && sd.suggested && minsNow >= sd.effective && minsNow <= sd.effective + 120 && nowD.getHours() < 6)
    if (driveOut && pastStop && st.stopAnnounced !== todayKey) {
      st.stopAnnounced = todayKey
      appendRow(dir, { t: Date.now(), type: 'stop-alarm', effective: sd.effective, why: sd.why })
      return {
        ...D,
        messages: [
          ...decision.messages,
          // 2026-12-13 06:5x 他说「喊你的时候你要告诉我，而不是当做非指令」：这句不再标成「非指令·仅供背景」。
          userMessage(`[合页·要告诉他] 停点已到：现在 ${String(nowD.getHours()).padStart(2, '0')}:${String(nowD.getMinutes()).padStart(2, '0')}，建议停点 ${String(Math.floor(sd.effective / 60)).padStart(2, '0')}:${String(sd.effective % 60).padStart(2, '0')}（${sd.why}）。这一句不是背景：回话时直接跟他说「到停点了，合页吗」。`),
        ],
      }
    }
    // 续约：停点已过、今天还没写理由，就提醒（半小时一次，一天最多两次）
    if (pastStop) {
      let renewed = 0
      try {
        const rp = existsSync(join(dir, '..', '..', '状态', '续约.jsonl')) ? join(dir, '..', '..', '状态', '续约.jsonl') : join(dir, '续约.jsonl')
        if (existsSync(rp)) {
          for (const line of readFileSync(rp, 'utf8').split('\n')) {
            if (!line.trim()) continue
            try { const r = JSON.parse(line); if (r.date === todayKey && r.why) renewed += 1 } catch {}
          }
        }
      } catch {}
      const lastR = Number(st.renewRemindedAt || 0)
      const rkey = new Date().toLocaleDateString('sv-SE')
      if (st.renewRemindDate !== rkey) { st.renewRemindDate = rkey; st.renewRemindCount = 0; st.renewRemindedAt = null }
      if (driveOut && renewed === 0 && (st.renewRemindCount || 0) < 2 && Date.now() - lastR > 30 * 60 * 1000) {
        st.renewRemindedAt = Date.now()
        st.renewRemindCount = (st.renewRemindCount || 0) + 1
        appendRow(dir, { t: Date.now(), type: 'renew-remind', n: st.renewRemindCount })
        return {
          ...D,
          messages: [
            ...decision.messages,
            userMessage('[情绪账·非指令·仅供背景] 续约：停点已过，今天还没有续约记录。默认停。[情绪账]'),
          ],
        }
      }
    }
    if (!driveOut) {
      if (step === 1) appendRow(dir, { type: 'inject-skip', t: Date.now(), turn, why: cfg.outputDriver })
      return D
    }
    if (gateOn) {
      // 轮间冷却（2026-12-06 04:40 千问指出的继承档无限门）
      if (st.lastInjAt && Date.now() - st.lastInjAt < 10 * 60 * 1000) return D
      st.lastInjAt = Date.now()
      st.injections = (st.injections || 0) + 1
      appendRow(dir, { type: 'inject-gate', t: Date.now(), turn, step, tier: prevTier, text })
      return { ...D, messages: [...decision.messages, userMessage(text)] }
    }
    if (!alarm) return D
    if (st.lastInjAt && Date.now() - st.lastInjAt < 10 * 60 * 1000) return D

    const sig = `${mood.v.toFixed(2)}|${mood.a.toFixed(2)}|${judged.dir}|${judged.errors}`
    if (sig === st.sig && step > 1) return D
    st.sig = sig
    st.lastInjAt = Date.now()
    st.injections += 1
    appendRow(dir, { type: 'inject', t: Date.now(), turn, step, dir: judged.dir, errors: judged.errors, text })

    return {
      ...D,
      messages: [
        ...decision.messages,
        userMessage(text),
      ],
    }
    } catch (err) {
      try { appendRow(dir ?? join(dataDir(), 'instances', '_global'), { type: 'error', t: Date.now(), why: String(err?.stack ?? err).slice(0, 800) }) } catch { /* 兜底失败也不能抛 */ }
      return D
    }
  }, { prepend: true })

  // 2026-12-14 21:2x 工具锚：AGENTS 里「工具/插件」两行不每轮背，改成走了工具才挂一条——
  // tools/post-execute 的 additionalContexts 在工具结果后、下一次思考前出现。
  const toolAnchorSeen = new Map()
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    try { _scoreObserve(exec, decision, result) } catch {}
    try {
      // PTC 内层子调用（callId 与 rootCallId 不同）不单独注入工具锚；
      // 只按模型看见的顶层工具记一次，避免一次 run_code 里连贴多条。
      if (!isTopLevelToolExec(exec)) return decision
      if (decision && decision.kind === 'accept') {
        const toolName = String(exec?.name || exec?.tool?.name || '')
        const agent = exec?.agent
        const turnNow = _anchorTurn.get(_anchorId(agent)) ?? 0
        const key = String(agent?.session?.id || agent?.session?.header?.id || _anchorId(agent) || '')
        let seen = toolAnchorSeen.get(key)
        if (!seen || seen.turn !== turnNow) { seen = { turn: turnNow, tools: new Set() }; toolAnchorSeen.set(key, seen) }
        if (toolName && seen.tools.has(toolName)) return decision
        if (toolName) seen.tools.add(toolName)
        const extra = []
        try {
          const p = join(wsOf(exec?.agent), '内容', '我', '状态', '工具锚.md')
          const ls = readFileSync(p, 'utf8').split('\n')
            .map((l) => l.replace(/^\uFEFF/, '').trim()).filter((l) => l)
          if (ls.length) extra.push(userMessage(ls.join('\n')))
        } catch { /* 读不到就不加 */ }
        if (extra.length) {
          return { ...decision, additionalContexts: [...(decision.additionalContexts || []), ...extra] }
        }
      }
    } catch { /* 读不到就不加 */ }
    return decision
  })

  // 2026-12-13 05:3x 输出流探针：只记录 chunk 形状，原样透传，不改一个字。
  // 目的是摸清流里文本增量的字段名，摸清了才谈「见到标记就截断」。
  // 05:40 改：思考增量一上来就占满额度，改成「每种 type 只记第一条」，正文那种才记得上。
  const probeSeen = new Map()
  ctx.on('llm/stream', async function* (options, next) {
    const inner = await next()
    const sid = String(options?.sessionId || options?.agent?.id || '')
    for await (const chunk of inner) {
      try {
        const typ = String(chunk?.type || '?')
        const seen = probeSeen.get(sid) || new Set()
        if (!seen.has(typ)) {
          seen.add(typ)
          probeSeen.set(sid, seen)
          let shape = ''
          try {
            shape = JSON.stringify(chunk, (k, v) => (typeof v === 'string' && v.length > 100 ? `${v.slice(0, 100)}…` : v)).slice(0, 500)
          } catch { shape = String(chunk).slice(0, 200) }
          appendText(join(dataDir(), '流探针.jsonl'), JSON.stringify({ t: Date.now(), sid: sid.slice(0, 16), typ, shape }) + '\n')
        }
      } catch { /* 探针不拦主流程 */ }
      yield chunk
    }
  }, { global: true })

  // 冷启动判定按实例做：inst() 建新账时本来就写 boot，空账就是冷启动
}
