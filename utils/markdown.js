/**
 * 轻量 Markdown 解析器（面向微信小程序 WXML 原生渲染）
 * 支持：代码块、表格、标题(#~######)、无序/有序列表、引用块、行内 **加粗**、*斜体*、`代码` 与 [链接](url)
 */

function parseInline(text) {
  if (!text) return [];
  const spans = [];
  const pattern = /(\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|\*([^*\n]+)\*)/g;
  let lastIndex = 0;
  let match = pattern.exec(text);

  while (match !== null) {
    if (match.index > lastIndex) {
      spans.push({ type: 'text', text: text.slice(lastIndex, match.index) });
    }
    if (match[2] !== undefined) {
      spans.push({ type: 'bold', text: match[2] });
    } else if (match[3] !== undefined) {
      spans.push({ type: 'code', text: match[3] });
    } else if (match[4] !== undefined && match[5] !== undefined) {
      spans.push({ type: 'link', text: match[4], url: match[5] });
    } else if (match[6] !== undefined) {
      spans.push({ type: 'italic', text: match[6] });
    }
    lastIndex = pattern.lastIndex;
    match = pattern.exec(text);
  }

  if (lastIndex < text.length) {
    spans.push({ type: 'text', text: text.slice(lastIndex) });
  }

  return spans.length ? spans : [{ type: 'text', text }];
}

function splitTableCells(line) {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map(cell => cell.trim());
}

function isTableSeparator(line) {
  if (!line || !line.includes('|')) return false;
  const cells = splitTableCells(line);
  return cells.length >= 2 && cells.every(c => /^:?-{2,}:?$/.test(c));
}

function isTableRow(line) {
  if (!line || !line.includes('|')) return false;
  return splitTableCells(line).length >= 2;
}

function parseMarkdown(markdown) {
  if (!markdown || typeof markdown !== 'string') return [];

  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // 围栏代码块
    const fenceMatch = line.match(/^```([\w-]*)\s*$/);
    if (fenceMatch) {
      const lang = fenceMatch[1] || '';
      const codeLines = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: 'code', lang, text: codeLines.join('\n') });
      continue;
    }

    // 空行
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // 表格（表头 + 分隔行 + 数据行）
    if (i + 1 < lines.length && isTableRow(line) && isTableSeparator(lines[i + 1])) {
      const headerCells = splitTableCells(line);
      const colCount = headerCells.length;
      const headers = headerCells.map(cell => parseInline(cell));
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && isTableRow(lines[i])) {
        const rawCells = splitTableCells(lines[i]);
        const normalized = [];
        for (let c = 0; c < colCount; c += 1) {
          normalized.push(parseInline(rawCells[c] || ''));
        }
        rows.push(normalized);
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // 标题 (# ~ ######)
    const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      blocks.push({
        type: 'heading',
        level: Math.min(4, headingMatch[1].length),
        spans: parseInline(headingMatch[2].trim())
      });
      i += 1;
      continue;
    }

    // 引用块
    if (/^>\s?/.test(line)) {
      const quoteLines = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({
        type: 'quote',
        spans: parseInline(quoteLines.join('\n'))
      });
      continue;
    }

    // 无序列表项
    const bulletMatch = line.match(/^\s*[-*•]\s+(.+)$/);
    if (bulletMatch) {
      blocks.push({
        type: 'bullet',
        spans: parseInline(bulletMatch[1])
      });
      i += 1;
      continue;
    }

    // 有序列表项
    const orderedMatch = line.match(/^\s*(\d+)\.\s+(.+)$/);
    if (orderedMatch) {
      blocks.push({
        type: 'ordered',
        marker: `${orderedMatch[1]}.`,
        spans: parseInline(orderedMatch[2])
      });
      i += 1;
      continue;
    }

    // 普通段落（合并连续普通文本行）
    const paraLines = [line];
    i += 1;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^```/.test(lines[i]) &&
      !/^#{1,6}\s+/.test(lines[i]) &&
      !/^>\s?/.test(lines[i]) &&
      !/^\s*[-*•]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !(i + 1 < lines.length && isTableRow(lines[i]) && isTableSeparator(lines[i + 1]))
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push({
      type: 'paragraph',
      spans: parseInline(paraLines.join('\n'))
    });
  }

  return blocks;
}

module.exports = {
  parseInline,
  parseMarkdown
};
