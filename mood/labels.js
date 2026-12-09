/**
 * 群聊标签层（2026-12-06 01:45）
 *
 * 只做两件事：把「这句话是谁说的」译成固定标签；把同一轮里的标签去重成一行。
 * 类别是硬的（主/人/AI/鱼/转述/不确定），别名只作显示。
 * 元数据缺失时落「不确定」，不靠语气猜——猜错一次，整本账的分量就歪了。
 */

export const KINDS = {
  master: '主',
  human: '人',
  ai: 'AI',
  fish: '鱼',
  relay: '转述',
  unknown: '不确定',
}

export function cleanAlias(alias) {
  const s = String(alias ?? '').replace(/[\[\]〔〕【】<>]/g, '').trim()
  return s.slice(0, 12) || '未知'
}

/** kind 只从元数据来；meta 缺失时用 defaultKind（DSH 单聊默认主）。 */
export function kindOf(meta, defaultKind = 'master') {
  if (!meta) return KINDS[defaultKind] ? defaultKind : 'unknown'
  // 显式类别优先：桥接层知道是谁，就别让标签去猜
  if (meta.kind && KINDS[meta.kind]) return meta.kind
  if (meta.relay === true || meta.forwardedFrom) return 'relay'
  if (meta.selfId && meta.id && String(meta.id) === String(meta.selfId)) return 'fish'
  if (meta.isBot || meta.bot === true) return 'ai'
  // 有名字/号码才敢判「人」；空壳元数据落回默认类，不硬填
  if (meta.name || meta.alias || meta.id) return 'human'
  return KINDS[defaultKind] ? defaultKind : 'unknown'
}

export function speakerTag(meta, defaultKind = 'master') {
  const kind = kindOf(meta, defaultKind)
  const alias = kind === 'master' ? '你' : cleanAlias(meta?.name ?? meta?.alias)
  return `〔${KINDS[kind]}·${alias}〕`
}

/** 从一段文字开头的〔类别·别名〕读回标签。 */
export function parseTag(text) {
  const m = String(text ?? '').match(/〔([^·〔〕]{1,4})·([^〔〕]{1,12})〕/)
  if (!m) return null
  const key = Object.keys(KINDS).find((k) => KINDS[k] === m[1])
  return key ? { kind: key, alias: m[2] } : null
}

/** 同一轮里出现过的标签，去重保序；空则空串。 */
export function tagsLine(tags) {
  const uniq = []
  for (const t of tags ?? []) if (t && !uniq.includes(t)) uniq.push(t)
  return uniq.length > 1 ? `在场：${uniq.join('')}` : ''
}
