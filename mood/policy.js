/**
 * mood/policy.js — 写盘守卫的「规矩」（2026-12-07 B1 从 paths.js 拆出）。
 * 规矩归中层：哪些目录不许写、哪些目录才许写，都在这里。
 * 路径本身不在这里拼（那是数据层 store 的事）。
 */
export const PROTECTED_SEGMENTS = ['compaction', 'session', 'system-prompt', 'agent-loop']
const SYSTEM_RE = [/^[A-Za-z]:[\\/]Windows([\\/]|$)/i, /^[A-Za-z]:[\\/]Program Files/i, /^[A-Za-z]:[\\/]ProgramData([\\/]|$)/i]

export const ALLOW_ROOTS = ['/内容/我/', '/dsh-shiguang-handover/data/', '/dsh-mood-ledger/']
// 插件自己的实例目录：里面也有 sessions/ 缓存，那是它的账房，不是宿主的会话目录
const INSTANCE_RE = /\/dsh-mood-ledger\/instances\//

export function isProtected(p) {
  const s = String(p || '').replace(/\\/g, '/')
  if (!s) return true
  if (PROTECTED_SEGMENTS.some((k) => s.toLowerCase().includes('/' + k))) return true
  return SYSTEM_RE.some((re) => re.test(s))
}

export function isAllowed(p) {
  const s = String(p || '').replace(/\\/g, '/')
  if (!s) return false
  if (SYSTEM_RE.some((re) => re.test(s))) return false
  if (INSTANCE_RE.test(s)) return true
  if (PROTECTED_SEGMENTS.some((k) => s.toLowerCase().includes('/' + k))) return false
  return ALLOW_ROOTS.some((a) => s.includes(a))
}
