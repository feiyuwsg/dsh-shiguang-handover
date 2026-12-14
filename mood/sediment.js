// -*- coding: utf-8 -*-
/** 沉淀层（2026-12-10 主人定三条）。
 *
 * 一句话：从"我挑、我判、我合"改成"从原文里抄、按次数排、只删一字不差的重复"。
 *
 * 三条硬规矩：
 * 1. 摘录必须是整句。切出来不是完整一句就不收——断章等于替它改意思。
 * 2. 权重 = 出现次数，不做人定衰减、不填"我觉得重要"。同一件事说三遍就是三次，
 *    读的人一眼能看出哪条是噪音。
 * 3. 合并只删完全重复：规范化后逐字相同（或同一条原话 id）才合。概念相近但字面不同的一律保留。
 *    宁可冗余，不可错合。
 *
 * 本文件是纯逻辑：不碰文件、不碰上下文，能被 _selftest_sediment.mjs 单独测。
 */

/** 比较前归一：去空白、全角→半角、标点统一、小写。
 *  只为了判断"是不是同一句"，不改存进去的原文。 */
export function normForCompare(s) {
  return String(s ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\u3000]+/g, '')
    .replace(/[，,]/g, ',')
    .replace(/[。．]/g, '.')
    .replace(/[！!]/g, '!')
    .replace(/[？?]/g, '?')
    .replace(/[；;]/g, ';')
    .replace(/[：:]/g, ':')
    .replace(/[「」『』“”‘’"'（）()]/g, '')
    .replace(/[、]/g, ',')
}

/** 取包含锚点的那一段原话。句号不是边界，只在原话太长时才退回去按标点切。
 *  - 整段不超过 WHOLE_MAX：整段收（他没打标点时，整段本来就是一个意思）；
 *  - 超长：按 。！？；换行 切成块，取含锚点的那一块；
 *  - 都不行：返回 ''，宁可不收，不截半句。
 */
export const WHOLE_MAX = 150
export function wholeSentence(text, anchor) {
  const raw = String(text ?? '').trim()
  if (!raw) return ''
  const a = normForCompare(anchor)
  if (!a) return ''
  if (!normForCompare(raw).includes(a)) return ''
  if ([...raw].length <= WHOLE_MAX) return raw
  const parts = raw.split(/(?<=[。！？；\n])/).map((x) => x.trim()).filter(Boolean)
  for (const p of parts) {
    if (normForCompare(p).includes(a) && [...p].length <= WHOLE_MAX) return p
  }
  return ''
}

/** 抄录判定（2026-12-10 主人定：引用的部分不进权重、不进注入，只留路径）。
 *  只认三种明确形态，不靠猜：
 *  1. 引用块：过半的行以 > 开头；
 *  2. 链接、地址：整条是 URL 或本地路径（@C:\… 、https://…）；
 *  3. 超长粘贴：超过 QUOTE_MIN 字。
 *  剩下的都当他说的话，宁可多算，不误标。 */
export const QUOTE_MIN = 300
/** 去掉引用块，只剩他自己写的字。 */
export function hisWords(text) {
  return String(text ?? '')
    .split('\n')
    .filter((l) => !l.trim().startsWith('>'))
    .join('\n')
    .trim()
}

export function classifyText(text) {
  const raw = String(text ?? '').trim()
  if (!raw) return 'say'
  // 主人 2026-12-10 19:34 定的切法：按行分开，以 > 开头的行去掉，剩下的就是他的话。
  // 去掉以后什么都不剩，整条就是引用；剩了字，就只留剩下的那些。没有 > 行的整条都是他的话。
  const hasQuote = raw.split('\n').some((l) => l.trim().startsWith('>'))
  if (!hasQuote) return 'say'
  return [...hisWords(raw)].length >= 8 ? 'say' : 'quote'
}

/** 把行分成「他说的话」与「抄录」两堆。他的话只保留引用块之外的部分。 */
export function splitQuoted(rows = []) {
  const said = []
  const copied = []
  for (const r of rows) {
    const kind = r?.kind ?? classifyText(r?.quote)
    if (kind === 'quote') { copied.push({ ...r, kind: 'quote' }); continue }
    const cleaned = hisWords(r?.quote)
    said.push({ ...r, kind: 'say', quote: cleaned || r?.quote })
  }
  return { said, copied }
}

/** 一条沉淀行的锚：原话 id 相同，或原句逐字相同（规范化后），都算同一条。 */
export function anchorKey(row) {
  const tx = normForCompare(row?.quote)
  if (tx) return 'tx:' + tx
  const id = row?.sayId
  if (id !== undefined && id !== null && String(id).trim() !== '') return 'id:' + String(id).trim()
  return ''
}

/** 权重 = 出现次数。输入任意多行，输出按锚归并后的行。
 *  不衰减、不打分、不读"重要性"。合并时保留最早的时间、收集全部来源 id。 */
export function countWeight(rows = []) {
  const map = new Map()
  for (const r of splitQuoted(rows).said) {
    if (!r || !r.quote) continue
    const k = anchorKey(r)
    const t = Number(r.t ?? 0)
    const cur = map.get(k)
    if (!cur) {
      map.set(k, {
        key: k,
        quote: r.quote,
        gist: r.gist ?? '',
        sayId: r.sayId ?? null,
        sources: r.sayId !== undefined && r.sayId !== null ? [r.sayId] : [],
        n: 1,
        first: t,
        last: t,
      })
      continue
    }
    cur.n += 1
    if (r.sayId !== undefined && r.sayId !== null && !cur.sources.includes(r.sayId)) cur.sources.push(r.sayId)
    if (t && (!cur.first || t < cur.first)) cur.first = t
    if (t > cur.last) cur.last = t
    // 同一条说了几遍，正文取最先那句整句，不取最短的
  }
  return [...map.values()]
}

/** 合并只删完全重复。规范化后逐字相同 / 锚相同才算重复。
 *  永远不因为"意思接近"而删——这是上一版最错的地方。 */
export function mergeCandidates(rows = []) {
  const merged = countWeight(rows)
  merged.sort((x, y) => (y.n - x.n) || ((y.last || 0) - (x.last || 0)))
  return merged
}

/** 注入用：按次数降序取前 n 条，带字数上限（超了就从后面丢，不从句子里截）。 */
export function pickByCount(rows = [], n = 3, budget = 160) {
  const merged = mergeCandidates(rows)
  const out = []
  let used = 0
  for (const r of merged) {
    if (out.length >= n) break
    const len = [...String(r.quote ?? '')].length
    if (used + len > budget) continue
    out.push(r)
    used += len
  }
  return out
}

/** 一行展示：次数 + 原句。不写"重要/次要"这类评价。 */
export function renderSediment(r) {
  const n = Number(r?.n ?? 1)
  return `〔${n} 次〕${r?.quote ?? ''}`
}
