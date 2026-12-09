/**
 * mood/keywords.js — 关键词判档（中层）。从 index.js 搬来，2026-12-07 B1。
 * 只做「文本 → 候选情绪」，不决定要不要上浮、不上写盘；待判落盘经 store。
 */
import path from 'node:path'
import { readIfExists, readJsonLines, writeAtomic } from './store.js'

export function defaultKeywordTable() {
  return {
      note: '本地关键词表：命中就不必调模型。他要加词就改这里，改完不用重装。',
      words: [
        { k: ['谢谢', '多谢', '感谢'], label: '感激', valence: 0.5, arousal: 0.3, intensity: 0.4 },
        { k: ['太好了', '成了', '搞定', '搞定了', '顺利', '喜欢', '满意', '放心'], label: '高兴', valence: 0.6, arousal: 0.4, intensity: 0.4, opposite: '失望' },
        { k: ['不行', '不对', '错了', '搞混', '幻觉', '不太好', '不太行', '没做好', '没用', '搞不定'], label: '挫败', valence: -0.5, arousal: 0.5, intensity: 0.5 },
        { k: ['烦', '别废话', '够了'], label: '烦躁', valence: -0.4, arousal: 0.6, intensity: 0.4 },
        { k: ['累', '困', '撑不住'], label: '疲惫', valence: -0.3, arousal: -0.4, intensity: 0.4 },
        { k: ['怕', '担心', '不敢'], label: '紧张', valence: -0.4, arousal: 0.5, intensity: 0.4 },
        { k: ['好奇', '有意思', '想试试'], label: '好奇', valence: 0.4, arousal: 0.4, intensity: 0.4 }
      ],
      negators: ['不', '没', '没有', '别', '未', '不是', '不太', '并不', '不要', '不会', '不能', '无须'],
      degree: { '非常': 1.5, '特别': 1.5, '极其': 1.6, '太': 1.3, '很': 1.3, '比较': 1.1, '有点': 0.6, '稍微': 0.6, '略': 0.6 },
      allowSingle: ['烦', '累', '怕', '慌'],
      rules: '一行一个情绪；同一个词可以出现在多行（会有多个候选）。判定取最长命中；同长不同情绪就返回多个候选，由调用者挑，不许猜。否定词在命中词前 4 字内出现奇数次时翻转效价；程度词按表放大缩小强度。单字词只收 allowSingle 里列出的。'
  };
}


export function judgeText(target, text) {
        const kwFile = path.join(target, '内容', '我', '情绪', '关键词.json');
        const raw = readIfExists(kwFile);
        if (!raw) return { hit: false };
        let table;
        try {
          table = JSON.parse(raw);
        } catch {
          return { hit: false };
        }
        if (!text.trim()) return { hit: false, state: 'empty', why: '空文本，不判也不记' };
        // E1（2026-12-04 05:00）：自指否定不判——「我不开心」是主谓自指+否定，
        // 机器判成「开心」正是今晚被点的那种错。命中也只进待判，等人确认。
        if (/我/.test(text) && /(不|没|别|并非|并没有)/.test(text)) {
          return { hit: false, state: 'pending', why: '自指否定：主语是「我」且句里有否定词，机器不判，进待判列' };
        }
        const NEG = table.negators || ['不', '没', '别', '未'];
        const DEG = table.degree || { '很': 1.3, '非常': 1.5, '有点': 0.6 };
        const SINGLE_OK = table.allowSingle || [];
        // 命题级否定：否的是整句（「他不是讨厌你」= 不是讨厌），与词级否定（「不高兴」）分开处理
        const SCOPE_NEG = ['不是', '并非', '并没有', '并不', '不算'];
        const hits = [];
        for (const row of table.words || []) {
          for (const k of row.k || []) {
            if (!k || !text.includes(k)) continue;
            if (String(k).length === 1 && !SINGLE_OK.includes(k)) continue;
            const at = text.indexOf(k);
            const before = text.slice(Math.max(0, at - 6), at);
            let scopeNeg = '';
            for (const sn of SCOPE_NEG) {
              if (before.includes(sn)) { scopeNeg = sn; break; }
            }
            const negText = scopeNeg ? before.replace(scopeNeg, '') : before;
            const sortedNeg = [...NEG].sort((a, b) => b.length - a.length);
            let negCount = 0;
            let scan = 0;
            while (scan < negText.length) {
              let hitNeg = '';
              for (const n of sortedNeg) {
                if (negText.startsWith(n, scan)) { hitNeg = n; break; }
              }
              const prev = scan > 0 ? negText[scan - 1] : '';
              const fakeNeg = (hitNeg === '别' && '特分告个识鉴区'.includes(prev)) || (hitNeg === '不是' && prev === '是');
              if (hitNeg && !fakeNeg) {
                negCount += 1;
                scan += hitNeg.length;
              } else if (hitNeg) {
                scan += hitNeg.length;
              } else scan += 1;
            }
            let degMul = 1;
            let degWord = '';
            for (const [d, m] of Object.entries(DEG)) {
              if (before.includes(d) && d.length >= degWord.length) { degMul = m; degWord = d; }
            }
            const negated = negCount % 2 === 1;
            let label = row.label;
            let valence = row.valence;
            let intensity = row.intensity * degMul;
            let whyNeg = '';
            if (scopeNeg) {
              // 整句被否：负面词不算数（「不是讨厌」就不是讨厌）；正面词翻成负面（「不是喜欢」= 不喜欢）
              if (row.valence < 0) continue;
              valence = -row.valence;
              label = row.opposite || ('不' + row.label);
              intensity *= 0.8;
              whyNeg = `整句被「${scopeNeg}」否掉（命题级），正面翻成「${label}」`;
            } else if (negated) {
              if (row.valence > 0) {
                valence = -row.valence;
                label = row.opposite || ('不' + row.label);
                whyNeg = `前 6 字里有否定词（${negCount} 个），正面翻转成负面（标成「${label}」）`;
              } else {
                intensity *= 0.7;
                whyNeg = `前 6 字里有否定词（${negCount} 个），负面词仍是负面，只减轻强度`;
              }
            }
            const arousal = negated ? Math.max(0, row.arousal * 0.9) : row.arousal;
            intensity = Math.max(0, Math.min(1, intensity));
            const why = [
              whyNeg,
              degWord ? `程度词「${degWord}」×${degMul}` : '',
              `词长 ${String(k).length}、位置 ${at}`,
            ].filter(Boolean).join('；');
            hits.push({ label, valence, arousal, intensity, k, negated: negated || !!scopeNeg, why,
              trace: { rule: 'keywords-v1', 词: k, 位置: at, 窗: 6, 否定: negCount, 整句否: scopeNeg || '', 程度: degWord || '', 倍率: degMul } });
          }
        }
        if (!hits.length) {
          // 认不出的话不丢：进「待判」。按频次保留——老话不挤掉常错的话
          try {
            const pend = path.join(target, '内容', '我', '情绪', '待判.jsonl');
            const rows = readJsonLines(pend);
            const stamp = new Date().toISOString().replace('T', ' ').slice(0, 19);
            const i = rows.findIndex((r) => r.text === text);
            if (i >= 0) {
              rows[i].n = (rows[i].n || 1) + 1;
              rows[i].t = stamp;
            } else {
              rows.push({ t: stamp, text, n: 1 });
            }
            const ranked = rows.slice().sort((a, b) => (a.n || 1) - (b.n || 1) || String(a.t).localeCompare(String(b.t)));
            const keep = ranked.slice(Math.max(0, ranked.length - 300));
            writeAtomic(pend, keep.map((r) => JSON.stringify(r)).join('\n') + '\n');
            return { hit: false, state: 'pending', why: '没命中，已写进待判（按频次保留），下次挖词带上' };
          } catch {
            return { hit: false, state: 'dropped', why: '没命中，而且待判写不进去——这条情绪读数就是空的，别当成「中性」' };
          }
        }
        const maxLen = Math.max(...hits.map((h) => String(h.k).length));
        const top = hits.filter((h) => String(h.k).length === maxLen);
        const labels = [...new Set(top.map((h) => h.label))];
        const ambiguous = labels.length > 1;
        const best = top[0];
        return {
          hit: true,
          state: 'hit',
          ambiguous,
          candidates: top.map((h) => ({ label: h.label, valence: h.valence, arousal: h.arousal, intensity: h.intensity, matched: h.k, negated: h.negated })),
          label: best.label,
          valence: best.valence,
          arousal: best.arousal,
          intensity: best.intensity,
          matched: best.k,
          negated: best.negated,
          why: best.why,
        };
}


// ——— 压缩痕迹监听（0.5.0）———
// 只记事实：哪一轮触发了压缩、surface 有没有被整体替换。不读对话、不判断内容。
