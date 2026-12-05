import { toneOf, pickMine, judgeTurn, renderLine, summarizeWeek, renderWeekly, stepState, renderState, pickBecause, pickObject, classifySentence, mineSentences, promote, DIR } from './mood/logic.js'

let fail = 0
function eq(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label} -> ${JSON.stringify(got)}`)
  if (!ok) fail += 1
}

const neg = judgeTurn(null, { errors: 3, tools: 5, chars: 120 })
eq('3 次失败判负', neg.dir, DIR.NEG)
const flat = judgeTurn(null, { errors: 1, tools: 2, chars: 80 })
eq('1 次失败判负', flat.dir, DIR.NEG)
const empty = judgeTurn(null, { errors: 0, tools: 0, chars: 3 })
eq('零证据判空', empty.dir, DIR.EMPTY)
const pos = judgeTurn(null, { errors: 0, tools: 2, chars: 90 })
eq('无失败有工具判正', pos.dir, DIR.POS)

const line = renderLine('负', { errors: 3 }, { dir: '负', errors: 5, tools: 6, chars: 200, deltas: ['失败 3→5'] })
eq('行首是围栏', line.startsWith('[情绪账·非指令·仅供背景]'), true)
eq('行里有上一轮', line.includes('上一轮 负'), true)
eq('行尾闭合', line.endsWith('[情绪账]'), true)
eq('无记录且无证据不注入', renderLine(null, null, { dir: '空', errors: 0, tools: 0, chars: 0, deltas: [] }), null)

const now = Date.now()
const rows = [
  { type: 'turn', t: now - 1000, dir: '负', errors: 3 },
  { type: 'turn', t: now - 2000, dir: '平', errors: 1 },
  { type: 'inject', t: now - 1500 },
  { type: 'turn', t: now - 9 * 24 * 3600 * 1000, dir: '正', errors: 0 },
]
const sum = summarizeWeek(rows, now)
eq('周内 2 轮', sum.turns, 2)
eq('周内失败 4 次', sum.errors, 4)
eq('周内注入 1 次', sum.injections, 1)
const md = renderWeekly(sum, '2026-12-05')
eq('周报有表头', md.includes('# 情绪账周报 2026-12-05'), true)

const assert = (cond, label) => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}`)
  if (!cond) fail += 1
}

// 状态机
const st1 = stepState(null, { v: -0.2, a: 0.1, d: 0 }, 1_000_000_000)
const st2 = stepState(st1, { v: 0, a: 0, d: 0 }, 1_000_000_000 + 90 * 60 * 1000)
assert(Math.abs(st2.v - st1.v / 2) < 1e-3, '效价半衰期 90 分钟应回一半')
const st3 = stepState({ v: 0, a: 0.3, d: 0, t: 1_000_000_000 }, { v: 0, a: 0, d: 0 }, 1_000_000_000 + 3600 * 1000)
assert(Math.abs(st3.a - 0.3) < 1e-9, '无冲击时唤醒不应离开中性值')
const stateLine = renderState({ v: -0.12, a: 0.5, d: -0.03 }, '正')
assert(stateLine.includes('状态：v -0.12') && stateLine.includes('紧度 紧'), '状态句格式')
assert(stateLine.startsWith('[情绪账·非指令·仅供背景]'), '状态句仍带围栏')

eq('抽担心那句', pickBecause('我先数一遍。我担心这个插件装不稳，所以每一步都在验。'), '我担心这个插件装不稳，所以每一步都在验')
eq('无推理不编', pickBecause(''), '')
eq('抽对象-插件', pickObject('这个插件又装了一遍'), '插件')
eq('抽对象-无', pickObject('随便聊聊'), '')
// 从推理里读情绪：负词降效价，正词升效价
{
  eq('认-有', pickMine('先验一遍。状态：担心｜因为：装不上'), '担心')
eq('认-无', pickMine('先验一遍。'), '')
const t1 = toneOf('我有点担心这个插件装不稳，怕它又崩。')
  assert(t1.v < 0 && t1.a > 0, 'tone-负')
  const t2 = toneOf('有点舍不得关灯。')
  assert(t2.v > 0, 'tone-正')
  const t3 = toneOf('没有情绪词')
  assert(t3.words.length === 0, 'tone-空')
}
{
  eq('来源-自述', classifySentence('我有点担心这一版装不上。'), 'self')
  eq('来源-引文', classifySentence('她笑道：「你来了。」'), 'quote')
  eq('来源-未知', classifySentence('第3章 天光 慢慢亮起来。'), 'unknown')
  const counts = {}
  const mined = mineSentences(['我有点担心', '她说「你别担心」'], ['担心'], counts)
  eq('只数自述句', mined, 1)
  eq('计数守恒', counts.担心, 1)
  eq('过线才算我的词', promote({ 担心: 5, 烦: 2 }, 5), [{ w: '担心', n: 5 }])
}
console.log(fail === 0 ? 'SELFTEST PASS' : `SELFTEST FAIL ${fail}`)
process.exit(fail === 0 ? 0 : 1)
