/**
 * mood/paths.js — 路径工具（2026-12-07 B1 起只留路径，规矩搬到 policy.js）。
 * 旧名 isProtected 仍从这里转出，免得别的模块一起断。
 */
import path from 'node:path'
import { isProtected, isAllowed } from './policy.js'

export { isProtected, isAllowed }

export function toPosix(p) {
  return String(p || '').replace(/\\/g, '/')
}

export function under(root, ...parts) {
  return path.join(root, ...parts)
}
