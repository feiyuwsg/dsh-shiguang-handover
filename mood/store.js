/**
 * mood/store.js — 数据层唯一的读写口（B1，2026-12-07）。
 *
 * 位置：数据层。只做搬运、校验、原子写；不做判断、不写人话。
 * 纪律：内容/我/** 的写入只许经这里；表现层（index.js）与中层（logic.js/keywords.js）
 *       都通过它写盘，不许自己 fs。
 */
import fs from 'node:fs'
import path from 'node:path'
import { isAllowed, isProtected } from './policy.js'

export function assertWritable(file) {
  const s = path.resolve(String(file)).replace(/\\/g, '/')
  if (isAllowed(s)) return s
  if (isProtected(s)) throw new Error('store：拒绝写宿主保护目录 ' + s)
  throw new Error('store：只许写 内容/我/ 与插件 data/，拒绝 ' + s)
}

export function writeAtomic(file, body) {
  const f = assertWritable(file)
  fs.mkdirSync(path.dirname(f), { recursive: true })
  const tmp = f + '.tmp-' + process.pid
  fs.writeFileSync(tmp, body, 'utf8')
  fs.renameSync(tmp, f)
}

export function readIfExists(file) {
  try {
    return fs.readFileSync(String(file), 'utf8')
  } catch {
    return null
  }
}

export function readJsonLines(file) {
  const raw = readIfExists(file)
  if (!raw) return []
  return raw.split('\n').filter(Boolean).map((line) => {
    try { return JSON.parse(line) } catch { return null }
  }).filter(Boolean)
}

export function appendJsonl(file, rows) {
  const f = assertWritable(file)
  fs.mkdirSync(path.dirname(f), { recursive: true })
  const body = (Array.isArray(rows) ? rows : [rows])
    .map((r) => JSON.stringify(r)).join('\n') + '\n'
  fs.appendFileSync(f, body, 'utf8')
}

export function appendText(file, text) {
  const f = assertWritable(file)
  fs.mkdirSync(path.dirname(f), { recursive: true })
  fs.appendFileSync(f, text, 'utf8')
}

export function writeJson(file, obj) {
  writeAtomic(file, JSON.stringify(obj, null, 2) + '\n')
}

export function writeIfMissing(file, content) {
  if (fs.existsSync(file)) return false
  writeAtomic(file, content)
  return true
}
