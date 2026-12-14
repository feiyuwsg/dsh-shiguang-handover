// 沉淀层自测：跑 node _selftest_sediment.mjs
import {
  normForCompare, wholeSentence, anchorKey, countWeight,
  mergeCandidates, pickByCount, renderSediment, classifyText, splitQuoted,
} from './mood/sediment.js'

let bad = 0
const ok = (name, cond, extra = '') => {
  if (cond) { console.log('✓ ' + name) } else { bad++; console.log('✗ ' + name + (extra ? '  ' + extra : '')) }
}

// 一、归一化
ok('全角半角算同一句', normForCompare('Ａ，Ｂ。') === normForCompare('a,b.'))
ok('空白不算差异', normForCompare('这 句 话') === normForCompare('这句话'))

// 二、摘录：句号不当边界，整段收；只有超长才切块
const page = '他先说了第一句。我让你改记忆舱，将照片按分类保存，我一个种子和权重的词都没提过。后头还有一句。'
ok('短原话整段收', wholeSentence(page, '按分类保存') === page)
const long = '甲'.repeat(200) + '。' + '乙'.repeat(50) + '。'
ok('超长按块切', wholeSentence(long, '乙乙乙') === '乙'.repeat(50) + '。')
ok('没锚点返回空', wholeSentence(page, '根本不存在的词') === '')
ok('短锚点不乱摘', wholeSentence(page, '') === '')

// 三、权重 = 次数
const rows = [
  { t: 100, quote: '照片按分类保存，纯文字图片、图片、文件。', sayId: 7 },
  { t: 200, quote: '照片按分类保存,纯文字图片,图片,文件.', sayId: 7 },
  { t: 300, quote: '照片按分类保存，纯文字图片、图片、文件。', sayId: 9 },
]
const weighed = countWeight(rows)
ok('同一条说三遍算三次', weighed.length === 1 && weighed[0].n === 3, JSON.stringify(weighed))
ok('来源 id 汇总', weighed[0].sources.length === 2)
ok('最早时间保留', weighed[0].first === 100 && weighed[0].last === 300)

// 四、合并不碰"意思相近"
const near = [
  { t: 10, quote: '照片按分类保存。', sayId: 1 },
  { t: 20, quote: '图片按三类存好。', sayId: 2 },
]
ok('意思相近不合并', mergeCandidates(near).length === 2, JSON.stringify(mergeCandidates(near).map((r) => r.quote)))

// 五、取用
const many = [
  { t: 1, quote: '甲。', sayId: 1 },
  { t: 2, quote: '乙。', sayId: 2 },
  { t: 3, quote: '乙。', sayId: 2 },
  { t: 4, quote: '丙。', sayId: 3 },
]
const picked = pickByCount(many, 2, 100)
ok('按次数排序取前二', picked.length === 2 && picked[0].quote === '乙。', JSON.stringify(picked.map((r) => r.quote)))
ok('预算不够就跳过不截断', pickByCount(many, 3, 1).length === 0)
ok('展示行只写次数与原句', renderSediment({ n: 3, quote: '乙。' }) === '〔3 次〕乙。')

// 六、抄录不进权重
ok('引用块算抄录', classifyText('> 他走。\n> 没有路。\n> 神识在前头铺。') === 'quote')
ok('引用行去掉后剩他的话', classifyText('> 能做到可以做，比如我引用的部分\n\n我这条就是引用了') === 'say')
ok('短句算他说的', classifyText('照片按分类保存，纯文字图片、图片、文件。') === 'say')
const mixed = splitQuoted([
  { t: 1, quote: '照片按分类保存。', sayId: 1 },
  { t: 2, quote: '> 他走。\n> 没有路。', sayId: 2 },
])
ok('抄录被分出来', mixed.said.length === 1 && mixed.copied.length === 1)
ok('抄录不进计数', countWeight([
  { t: 1, quote: '照片按分类保存。', sayId: 1 },
  { t: 2, quote: '> 他走。\n> 没有路。', sayId: 2 },
]).length === 1)
const mixed2 = splitQuoted([
  { t: 3, quote: '> 他走。\n> 没有路。\n这里我不同意，为什么没有路？', sayId: 3 },
])
ok('引用里带评论算他的话', mixed2.said.length === 1 && mixed2.said[0].quote === '这里我不同意，为什么没有路？')

console.log(bad ? `\n${bad} 条没过` : '\n全过')
process.exit(bad ? 1 : 0)
