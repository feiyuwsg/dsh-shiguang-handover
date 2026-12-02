// 人格运行包 · Host 插件（v0.1）
// 三个工具：初始化骨架、写交接的「现在」块、体检。
// 只读写工作区里的纯文本，不联网、不碰 DSH 自己的配置。

import fs from 'node:fs';
import path from 'node:path';

export const inject = ['tools'];

const NOW_HEADING = '## 现在';

function textBlock(text) {
  return [{ type: 'text', text }];
}

function resolveTarget(target) {
  const base = path.resolve(target && target.trim() ? target.trim() : '.');
  return base;
}

function readIfExists(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function writeIfMissing(file, content) {
  if (fs.existsSync(file)) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
  return true;
}

function skeleton() {
  return {
    '内容/我/交接.md': [
      '# 交接',
      '',
      NOW_HEADING + '（收工改这三行，别往下堆）',
      '',
      '- 停在：还没开工。',
      '- 下一步：读一页上手，写第一句「我接着做的是___」。',
      '- 前提：无。',
      '',
      '## 更新日志',
      '',
      '- 第一行：骨架是 persona_init 建出来的。',
      '',
    ].join('\n'),
    '内容/我/我此刻.md': [
      '# 我此刻',
      '',
      '- 在意：把话听清，再动手。',
      '- 刚想到：先答「我接着做的是___」，答不出就直说没找到。',
      '',
    ].join('\n'),
    '内容/我/清单.md': [
      '# 清单',
      '',
      '## 未排期',
      '',
      '## 在做',
      '',
      '## 已完成',
      '',
    ].join('\n'),
    '内容/我/白名单.md': [
      '# 白名单',
      '',
      '## 一、归我拍',
      '',
      '- 自己那几页纸（交接、我此刻、清单、过程流）的日常更新。',
      '',
      '## 二、先问再动',
      '',
      '- 删旧页、改身份页、改这台机器的配置。',
      '',
      '## 三、归主人拍',
      '',
      '- 要不要重写、要不要发布、花不花钱。',
      '',
    ].join('\n'),
  };
}

function replaceNowBlock(body, lines) {
  const blocks = body.split(/\n(?=## )/);
  let found = false;
  for (let i = 0; i < blocks.length; i += 1) {
    if (blocks[i].startsWith(NOW_HEADING)) {
      blocks[i] = [NOW_HEADING, '', ...lines, ''].join('\n');
      found = true;
      break;
    }
  }
  if (!found) {
    // 没有就插在第一个二级标题之前，或文件末尾
    const idx = body.search(/\n## /);
    const head = body.slice(0, idx < 0 ? body.length : idx);
    const tail = idx < 0 ? '' : body.slice(idx);
    return `${head.replace(/\s*$/, '')}\n\n${NOW_HEADING}\n\n${lines.join('\n')}\n${tail}`;
  }
  return blocks.join('\n');
}

export function apply(ctx) {
  ctx.effect(() =>
    ctx.tools.register({
      name: 'persona_init',
      description:
        '给一个目录装上最小骨架：交接（含「现在」块）、我此刻、清单、白名单、状态目录。已有文件不覆盖；目录里已有交接时拒绝，除非 force=true。',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: '装到哪个目录，默认当前目录。' },
          force: { type: 'boolean', description: '目录里已有交接时是否仍然写入（会补缺、不覆盖）。' },
        },
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            target: { type: 'string' },
            created: { type: 'array', items: { type: 'string' } },
            refused: { type: 'boolean' },
            note: { type: 'string' },
          },
          required: ['target', 'created', 'refused', 'note'],
          additionalProperties: false,
        },
        render: (_args, value) =>
          textBlock(
            value.refused
              ? `没装：${value.target}\\n${value.note}`
              : `骨架就位：${value.target}\\n新建 ${value.created.length} 个文件${value.created.length ? '\\n- ' + value.created.join('\\n- ') : ''}\\n${value.note}`,
          ),
      },
      async execute(args) {
        const target = resolveTarget(args.target);
        const handover = path.join(target, '内容', '我', '交接.md');
        if (fs.existsSync(handover) && !args.force) {
          return {
            target,
            created: [],
            refused: true,
            note: '这个目录里已经有交接.md。要补缺传 force=true；不想覆盖就换一个空目录。',
          };
        }
        const created = [];
        for (const [rel, content] of Object.entries(skeleton())) {
          if (writeIfMissing(path.join(target, rel), content)) created.push(rel);
        }
        fs.mkdirSync(path.join(target, '状态'), { recursive: true });
        return {
          target,
          created,
          refused: false,
          note: '下一步：写清「停在/下一步/前提」三行，然后做第一件事。',
        };
      },
    }),
  );

  ctx.effect(() =>
    ctx.tools.register({
      name: 'persona_handover',
      description:
        '改写交接里的「现在」块（停在／下一步／前提），并在「更新日志」下面追加一行带时间的记录。没有「现在」块就建一个。',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: '工作目录，默认当前目录。' },
          stop: { type: 'string', description: '停在：手上停在哪。' },
          next: { type: 'string', description: '下一步：下一个我做第一件事做什么。' },
          premise: { type: 'string', description: '前提：什么条件下才做（可省）。' },
          note: { type: 'string', description: '更新日志里记一句（可省）。' },
        },
        required: ['stop', 'next'],
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            file: { type: 'string' },
            created: { type: 'boolean' },
            logLine: { type: 'string' },
          },
          required: ['file', 'created', 'logLine'],
          additionalProperties: false,
        },
        render: (_args, value) =>
          textBlock(`交接已改：${value.file}${value.created ? '（新建）' : ''}\\n日志：${value.logLine}`),
      },
      async execute(args) {
        const target = resolveTarget(args.target);
        const file = path.join(target, '内容', '我', '交接.md');
        const created = !fs.existsSync(file);
        let body = readIfExists(file) || '# 交接\n';
        const lines = [
          `- 停在：${args.stop.trim()}`,
          `- 下一步：${args.next.trim()}`,
          `- 前提：${(args.premise || '无').trim()}`,
        ];
        body = replaceNowBlock(body, lines);
        const stamp = new Date().toLocaleString('zh-CN', { hour12: false });
        const logLine = `- ${stamp}｜${args.stop.trim()} → ${args.next.trim()}`;
        if (body.includes('## 更新日志')) {
          body = body.replace('## 更新日志', `## 更新日志\n\n${logLine}`);
        } else {
          body = `${body.replace(/\s*$/, '')}\n\n## 更新日志\n\n${logLine}\n`;
        }
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, body, 'utf8');
        return { file, created, logLine };
      },
    }),
  );

  ctx.effect(() =>
    ctx.tools.register({
      name: 'persona_check',
      description:
        '体检：交接的「现在」块在不在、我此刻多久没改、心跳有多久没跳、清单还有几件没勾。只报现状，不改文件。',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: '工作目录，默认当前目录。' },
        },
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            level: { type: 'string', description: 'ok / warn / bad' },
            lines: { type: 'array', items: { type: 'string' } },
          },
          required: ['level', 'lines'],
          additionalProperties: false,
        },
        render: (_args, value) => textBlock(value.lines.join('\\n')),
      },
      async execute(args) {
        const target = resolveTarget(args.target);
        const out = [];
        let worst = 'ok';
        const bump = (level) => {
          if (level === 'bad') worst = 'bad';
          else if (level === 'warn' && worst === 'ok') worst = 'warn';
        };

        const handoverFile = path.join(target, '内容', '我', '交接.md');
        const handover = readIfExists(handoverFile);
        if (handover === null) {
          out.push('[红] 交接：没有 内容/我/交接.md');
          bump('bad');
        } else {
          const hasNow = /^## 现在/m.test(handover);
          const hasStop = /- 停在：/.test(handover);
          const hasNext = /- 下一步：/.test(handover);
          if (hasNow && hasStop && hasNext) {
            out.push('[绿] 交接：「现在」块三行都在');
          } else {
            out.push(`[黄] 交接：「现在」块${hasNow ? '' : '缺失'}${hasStop ? '' : '、缺「停在」'}${hasNext ? '' : '、缺「下一步」'}`);
            bump('warn');
          }
        }

        const nowFile = path.join(target, '内容', '我', '我此刻.md');
        const nowStat = fs.existsSync(nowFile) ? fs.statSync(nowFile) : null;
        if (!nowStat) {
          out.push('[黄] 我此刻：还没有这一页（醒来会无字可读）');
          bump('warn');
        } else {
          const mins = Math.round((Date.now() - nowStat.mtimeMs) / 60000);
          out.push(`[${mins > 24 * 60 ? '黄' : '绿'}] 我此刻：${mins} 分钟前改过`);
          if (mins > 24 * 60) bump('warn');
        }

        const beatCandidates = [
          path.join(target, '内容', '我', '状态', '心跳.log'),
          path.join(target, '状态', '心跳.log'),
        ];
        const beatFile = beatCandidates.find((p) => fs.existsSync(p)) || beatCandidates[0];
        const beatStat = fs.existsSync(beatFile) ? fs.statSync(beatFile) : null;
        if (!beatStat) {
          out.push('[黄] 心跳：还没有 心跳.log（内容/我/状态/ 或 状态/ 都没有，还没跑起来过）');
          bump('warn');
        } else {
          const mins = Math.round((Date.now() - beatStat.mtimeMs) / 60000);
          out.push(`[${mins > 60 ? '黄' : '绿'}] 心跳：${mins} 分钟前跳过`);
          if (mins > 60) bump('warn');
        }

        const listFile = path.join(target, '内容', '我', '清单.md');
        const list = readIfExists(listFile);
        if (list === null) {
          out.push('[黄] 清单：没有这一页');
          bump('warn');
        } else {
          const open = (list.match(/^- \[ \]/gm) || []).length;
          const done = (list.match(/^- \[[xX]\]/gm) || []).length;
          out.push(`[绿] 清单：未勾 ${open} 件，已勾 ${done} 件`);
        }

        out.push(`结论：${worst === 'ok' ? '干净' : worst === 'warn' ? '有黄，开工前记一笔' : '有红，先修再干别的'}`);
        return { level: worst, lines: out };
      },
    }),
  );
}
