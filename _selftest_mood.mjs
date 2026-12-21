import { touchesHardZone, toneOf, pickMine, judgeTurn, renderLine, summarizeWeek, renderWeekly, stepState, renderState, pickBecause, pickObject, classifySentence, mineSentences, promote, asksAtEnd, controlOf, isCorrection, DIR, pressOf, classifyTier, uncertaintyOf, tierAction, impactOf, claimShape, claimIntensity } from './mood/logic.js'
import { speakerTag, parseTag, tagsLine, kindOf } from './mood/labels.js'
import { isTopLevelToolExec } from './mood/logic.js'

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

const now2 = Date.now()
const rows = [
  { type: 'turn', t: now2 - 1000, dir: '负', errors: 3 },
  { type: 'turn', t: now2 - 2000, dir: '平', errors: 1 },
  { type: 'inject', t: now2 - 1500 },
  { type: 'turn', t: now2 - 9 * 24 * 3600 * 1000, dir: '正', errors: 0 },
]
const sum = summarizeWeek(rows, now2)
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
{
  eq('带问-问号结尾', asksAtEnd('主人，这个要你来拍？'), true)
  eq('带问-最后一行问', asksAtEnd('先这样。\n\n主人，A 还是 B？'), true)
  eq('带问-记录行结尾', asksAtEnd('结论如此。\n\n〔记录 v+0.01 对象：x〕'), false)
  const rows = [{ type: 'turn', t: Date.now(), dir: '正', asked: true }, { type: 'turn', t: Date.now(), dir: '平', asked: false }]
  const sum = summarizeWeek(rows, Date.now())
  eq('周报带问计数', sum.asked, 1)
  assert(renderWeekly(sum, '2026-12-05').includes('末尾带问的轮 | 1／2（50%）'), '周报带问一行')
}
{
  eq('标签-主', speakerTag({ kind: 'master' }), '〔主·你〕')
  eq('标签-人', speakerTag({ kind: 'human', name: '阿青' }), '〔人·阿青〕')
  eq('标签-AI', speakerTag({ isBot: true, name: '千问' }), '〔AI·千问〕')
  eq('标签-鱼', speakerTag({ kind: 'fish', name: '拾光' }), '〔鱼·拾光〕')
  eq('标签-转述', speakerTag({ relay: true, name: '千问' }), '〔转述·千问〕')
  eq('标签-未知', speakerTag({}, 'unknown'), '〔不确定·未知〕')
  eq('标签-元数据优先', kindOf({ kind: 'master', isBot: true }), 'master')
  eq('标签-读回', parseTag('〔AI·千问〕 他说完就走了'), { kind: 'ai', alias: '千问' })
  eq('标签-单人不出行', tagsLine(['〔主·你〕']), '')
  eq('标签-多人出行', tagsLine(['〔主·你〕', '〔人·阿青〕', '〔主·你〕']), '在场：〔主·你〕〔人·阿青〕')
  eq('控制-全成功', controlOf({ tools: 6, errors: 0 }), 0.5)
  eq('控制-全失败', controlOf({ tools: 6, errors: 6 }), -0.5)
  eq('控制-复测红', controlOf({ tools: 2, errors: 0, retest: 'red' }), 0.3)
  eq('控制-没信号', controlOf({}), 0)
  eq('纠正-真', isCorrection('不对，法则真空应该是稳定为0'), true)
  eq('纠正-引文不算', isCorrection('> 他重新对准那道缝'), false)
  eq('纠正-不对劲不算', isCorrection('不对劲，读者立刻看出来了'), false)
  eq('纠正-重新思考算', isCorrection('这一次太刻意了，重新思考'), true)
  eq('控制-弱词降系数', controlOf({ tools: 4, errors: 1, corrected: true, reasoning: '不知道怎么办，搞不定' }), 0.1)
}

  // 七档（2026-12-06 03:32）
  eq('档-顺', classifyTier({ press: 0.2, unc: 0, ctl: 0.6, hi: 0.5, lo: 0.3 }), '顺')
  eq('档-静', classifyTier({ press: 0.2, unc: 0, ctl: -0.6, hi: 0.5, lo: 0.3 }), '静')
  eq('档-紧', classifyTier({ press: 0.6, unc: 0.2, ctl: 0.1 }), '紧')
  eq('档-惧', classifyTier({ press: 0.6, unc: 0.9, ctl: 0.1 }), '惧')
  eq('档-堵', classifyTier({ press: 0.6, unc: 0.9, ctl: -0.6, blocked: true }), '堵')
  eq('档-火', classifyTier({ press: 0.3, unc: 0, ctl: 0.0, blocked: true, hi: 0.5, lo: 0.3 }), '火')
  eq('档-继承', classifyTier({ press: 0.40, unc: 0.3, ctl: 0.2, hi: 0.5, lo: 0.3 }), '继承')
  eq('档-空', classifyTier({ hasSignal: false }), '空')
  eq('压力-加连轴', pressOf({ v: 0.04, errors: 0, tools: 5, ms: 30 * 60000, streakMin: 480 }) > 0.3, true)
  eq('不确定-重复失败', uncertaintyOf({ errors: 0, tools: 5, corrected: false, reasoning: '', sameObjectFails: 2 }) >= 0.2, true)


// 门一（2026-12-06 03:42）
eq('门一-紧', tierAction('紧'), '先结论、两句理由、不动手先问')
eq('门一-惧', tierAction('惧'), '先确认前提再动手，别猜')
eq('门一-堵', tierAction('堵'), '只问一个具体问题，不承诺时间，换法再试')
eq('门一-火', tierAction('火'), '说清卡点与绕路，不硬撞同一面墙')
eq('门一-顺', tierAction('顺'), '可多说一句、可提下一步')
eq('门一-空', tierAction('空'), '')


// 周检四数（2026-12-06 03:50）
const now = Date.now()
const rows2 = [
  { type: 'turn', t: now2 - 5000, dir: '负', chars: 100, mine: '担心', ctl: { corrected: true } },
  { type: 'turn', t: now2 - 4000, dir: '负', chars: 200, mine: '担心' },
  { type: 'inject-gate', t: now2 - 3000 },
  { type: 'turn', t: now2 - 2000, dir: '负', chars: 120, ctl: { corrected: true } },
  { type: 'inject-gate', t: now2 - 1000 },
]
const ws = summarizeWeek(rows2, now2)
eq('门一 次数', ws.gate.n, 2)
eq('门一 有词轮', ws.wordHits, 2)
eq('门一 命中率', ws.gate.hitPct, 100)
eq('门一 做法变化', ws.gate.changePct, 50)
eq('门一 误报', ws.gate.falsePct, 50)


// 积压源（2026-12-06 03:53）
eq('积压-无', pressOf({ v: 0, errors: 0, tools: 2, ms: 60000, streakMin: 60, backlog: 0 }), 0.145)
eq('积压-两条', pressOf({ v: 0, errors: 0, tools: 2, ms: 60000, streakMin: 60, backlog: 2 }), 0.239)


// 月检锚（2026-12-06 03:58）：偏严时同样 press 不再判紧
eq('锚-默认判紧', classifyTier({ press: 0.47, unc: 0, ctl: 0.5, blocked: false, hasSignal: true }), '紧')
eq('锚-偏严不紧', classifyTier({ press: 0.47, unc: 0, ctl: 0.5, blocked: false, hasSignal: true, hi: 0.5, lo: 0.35 }), '继承')

// 硬闸四组（2026-12-06 04:48）
eq('硬闸-压缩', touchesHardZone('compaction/abc 压缩'), true)
eq('硬闸-正常', touchesHardZone('正常的一句话'), false)

// because 中文门槛 + 重复失败权重（2026-12-06 15:53）
eq('because-英文句不要', pickBecause('Better: create a scheduled task for 2026-12-07 10:00 this_session now'), '')
eq('because-中文句要', pickBecause('我担心这个测不稳，所以先跑两遍。').includes('担心'), true)
eq('repeat-效价扣到下限', impactOf({ errors: 1, tools: 0, repeat: 2 }).v <= -0.24, true)
  // 2026-12-14 00:22 旧断言写的是 judge-v2 之前的系数（一次失败扣 0.06），公式 12-12 调过之后
  // 一直红着。改成验不变式：repeat=0 时不该有额外扣分；repeat 一加上去，效价只会更低。
  {
    const base = impactOf({ errors: 1, tools: 0, repeat: 0 }).v
    const withRepeat = impactOf({ errors: 1, tools: 0, repeat: 1 }).v
    eq('repeat-无重复不扣', base < 0 && withRepeat < base, true)
  }
eq('repeat-不确定度加', Math.round(uncertaintyOf({ errors: 1, tools: 4, sameObjectFails: 2 }) * 1000), 300)

// 认领出口影子期（2026-12-06 16:00）
eq('认-带对象', claimShape('我有点烦这件事：又改回去了。').claim, 'say')
eq('认-缺对象算未认', claimShape('我有点烦。').claim, 'quiet')
eq('认-无自陈句', claimShape('改好了，单测通过。').claim, 'quiet')
eq('强度-按 v 算', claimIntensity({ v: -0.61, a: 0.3, d: 0, press: 0.2 }), 0.61)
eq('强度-跳变抬到中强', claimIntensity({ v: 0.02, a: 0.3, d: 0, press: 0.1, jump: -0.4 }), 0.6)

// 2026-12-21 PTC 一次 run_code 内的子调用不应各贴一条工具锚
eq('工具锚-顶层调用', isTopLevelToolExec({ callId: 'call_1', rootCallId: 'call_1' }), true)
eq('工具锚-缺 rootCallId 的旧形状', isTopLevelToolExec({ callId: 'call_1' }), true)
eq('工具锚-PTC 子调用跳过', isTopLevelToolExec({ callId: 'call_1:ptc:2', rootCallId: 'call_1' }), false)

console.log(fail === 0 ? 'SELFTEST PASS' : `SELFTEST FAIL ${fail}`)
process.exit(fail === 0 ? 0 : 1)
