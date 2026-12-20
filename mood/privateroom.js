/**
 * 2026-12-16 主人定：主对话正面交流，自主轮私下想事；连通又分开。
 * 这里只放纯判定，便于单测（不读盘、不碰 DSH）。
 */

/** 这条 user 文本是不是自醒注入（调度提醒 / speak-up），不是主人的原话。 */
export function isSelfWakeText(s) {
  const t = String(s || '').trim()
  if (!t) return false
  if (t.startsWith('[SCHEDULE REMINDER BATCH]')) return true
  if (t.includes('This is a scheduled message from the user')) return true
  if (t.startsWith('<speak-up>')) return true
  if (t.includes('这是你自己想主动对他说一句话的时候')) return true
  return false
}

/** 从原话账里挑主格会话最近一条真人原话（按时间顺序给行）。没有就返回空串，不拿别人的补。 */
export function pickLatestMainSpeech(rows, mainSid) {
  const sid = String(mainSid || '')
  if (!sid || !Array.isArray(rows)) return ''
  for (let i = rows.length - 1; i >= 0; i--) {
    const o = rows[i]
    if (!o || o.role !== 'user') continue
    if (String(o.sid || '') !== sid) continue
    const t = String(o.text || '').trim()
    if (!t || /[〖⟦]/.test(t) || isSelfWakeText(t)) continue
    return t
  }
  return ''
}
