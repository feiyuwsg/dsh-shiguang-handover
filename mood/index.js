/**
 * 情绪账（dsh-mood-ledger）
 *
 * 自己启动、自己触发、自己收尾：不要求角色记得写任何东西。
 * 每个模型步骤前，从会话历史里扫出本轮证据（工具失败、工具数、产出字数），
 * 生成一行事实句注入；每轮结束把指针写进本账；每 7 天写一份周报。
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, copyFileSync, statSync, renameSync as _renameSync } from 'node:fs'
import { buildSignal, buildJudge, assertRow, FILE as WF } from './writer.js';
import { writeAtomic, appendText } from './store.js'
import { judgeText as judgeTextOld } from './keywords.js'

// 2026-12-07 B1：写盘统一走数据层 store（只换入口，不改行为）
const appendFileSync = (file, text) => appendText(file, text)
const writeFileSync = (file, body) => writeAtomic(file, body)
const renameSync = (a, b) => { if (existsSync(a)) _renameSync(a, b) }
import { join } from 'node:path'
import { isProtected } from './paths.js'
import { speakerTag, tagsLine } from './labels.js'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'
import { randomUUID, createHash } from 'node:crypto'
import { judgeTurn, impactOf, controlOf, DEFAULT_W, correctionSignal, stepState, renderState, pickBecause, pickObject, toneOf, pickMine, pickWeak, asksAtEnd, classifySentence, mineSentences, promote, skeletonRow, summarizeWeek, renderWeekly, decideStop, keepDescriptive, uncertaintyOf, pressOf, classifyTier, tierAction, relationOf, rollbackOf, RELATION_ACTIONS, touchesHardZone, claimShape, claimIntensity } from './logic.js'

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

  ctx.on('agent/pre-step', async ({ agent, turn, step, signal }, next) => {
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted) return decision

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
              const skRow = skeletonRow(mood, judged.dir, st.turn, { object: row.object, because: saidBecause, intensity: inten, press, source: 'mood-ledger', trace: { ...(judged.trace || {}), 档: judged.dir, press } })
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
    try { appendRow(dir, { type: 'perf', t: Date.now(), scanMs, events: agent?.session?.seq ?? 0, incomplete: cur.incomplete === true }) } catch {}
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
    // 2026-12-06 04:05 他点破：注入里写「档：紧」就是把情绪名写进上下文。
    // 改成只写事实与可用做法：事实来自本轮判档的差异（失败 0→2 之类），做法来自档，但名不进上下文。
    const fact = (judged.deltas && judged.deltas[0]) || (cur.errors > 0 ? `本轮失败 ${cur.errors} 次` : '这一轮不顺')
    const relAct = st.prev?.relation && st.prev.relation !== '保留' ? RELATION_ACTIONS[st.prev.relation] : ''
    const relPart = relAct ? `｜可用靠近：${relAct}` : ''
    if (gateOn && text) text = text.replace('[情绪账]', `｜${fact}｜可用做法：${tierAction(prevTier)}${relPart} [情绪账]`)
    if (!text) return decision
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
        ...decision,
        messages: [
          ...decision.messages,
          userMessage(`[情绪账·非指令·仅供背景] 停点：现在 ${String(nowD.getHours()).padStart(2, '0')}:${String(nowD.getMinutes()).padStart(2, '0')}，建议的停点是 ${String(Math.floor(sd.effective / 60)).padStart(2, '0')}:${String(sd.effective % 60).padStart(2, '0')}（${sd.why}）。合页时间已到。[情绪账]`),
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
          ...decision,
          messages: [
            ...decision.messages,
            userMessage('[情绪账·非指令·仅供背景] 续约：停点已过，今天还没有续约记录。默认停。[情绪账]'),
          ],
        }
      }
    }
    if (!driveOut) {
      if (step === 1) appendRow(dir, { type: 'inject-skip', t: Date.now(), turn, why: cfg.outputDriver })
      return decision
    }
    if (gateOn) {
      // 轮间冷却（2026-12-06 04:40 千问指出的继承档无限门）
      if (st.lastInjAt && Date.now() - st.lastInjAt < 10 * 60 * 1000) return decision
      st.lastInjAt = Date.now()
      st.injections = (st.injections || 0) + 1
      appendRow(dir, { type: 'inject-gate', t: Date.now(), turn, step, tier: prevTier, text })
      return { ...decision, messages: [...decision.messages, userMessage(text)] }
    }
    if (!alarm) return decision
    if (st.lastInjAt && Date.now() - st.lastInjAt < 10 * 60 * 1000) return decision

    const sig = `${mood.v.toFixed(2)}|${mood.a.toFixed(2)}|${judged.dir}|${judged.errors}`
    if (sig === st.sig && step > 1) return decision
    st.sig = sig
    st.lastInjAt = Date.now()
    st.injections += 1
    appendRow(dir, { type: 'inject', t: Date.now(), turn, step, dir: judged.dir, errors: judged.errors, text })

    return {
      ...decision,
      messages: [
        ...decision.messages,
        userMessage(text),
      ],
    }
    } catch (err) {
      try { appendRow(dir ?? join(dataDir(), 'instances', '_global'), { type: 'error', t: Date.now(), why: String(err?.stack ?? err).slice(0, 800) }) } catch { /* 兜底失败也不能抛 */ }
      return decision
    }
  }, { prepend: true })

  // 冷启动判定按实例做：inst() 建新账时本来就写 boot，空账就是冷启动
}
