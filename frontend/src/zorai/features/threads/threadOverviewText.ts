export type ThreadOverviewLineStyle = "text" | "strong" | "heading" | "code" | "quote";

export type ThreadOverviewLine = {
  style: ThreadOverviewLineStyle;
  indent: number;
  words: [number, number][];
};

const FENCE = /^\s*(```|~~~)/;
const HEADING = /^\s*#{1,6}\s+/;
const LIST = /^(\s*)([-*+]|\d+[.)])\s+/;
const QUOTE = /^\s*>\s?/;
const STRONG = /^\s*(\*\*|__).+(\*\*|__)\s*$/;

export function threadOverviewTextLines(text: string, charsPerLine: number): ThreadOverviewLine[] {
  const width = Math.max(8, Math.floor(charsPerLine));
  const lines: ThreadOverviewLine[] = [];
  let inCode = false;
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (FENCE.test(raw)) {
      inCode = !inCode;
      lines.push({ style: "code", indent: 0, words: [] });
      continue;
    }
    if (inCode) {
      const indent = Math.min(raw.length - raw.trimStart().length, width - 1);
      lines.push({ style: "code", indent, words: wordSpans(raw.trimStart().slice(0, width - indent)) });
      continue;
    }
    if (raw.trim() === "") {
      lines.push({ style: "text", indent: 0, words: [] });
      continue;
    }
    let style: ThreadOverviewLineStyle = "text";
    let body = raw;
    let indent = 0;
    if (HEADING.test(body)) {
      style = "heading";
      body = body.replace(HEADING, "");
    } else if (QUOTE.test(body)) {
      style = "quote";
      body = body.replace(QUOTE, "");
      indent = 2;
    } else if (STRONG.test(body)) {
      style = "strong";
    }
    const list = LIST.exec(body);
    if (list) {
      indent += list[1].length + 2;
      body = `• ${body.slice(list[0].length)}`;
    }
    lines.push(...wrapLine(stripInlineMarkdown(body), Math.max(4, width - indent), style, indent));
  }
  return lines;
}

function stripInlineMarkdown(text: string): string {
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|`)/g, "")
    .trim();
}

function wrapLine(
  text: string,
  width: number,
  style: ThreadOverviewLineStyle,
  indent: number,
): ThreadOverviewLine[] {
  const lines: ThreadOverviewLine[] = [];
  let words: [number, number][] = [];
  let column = 0;
  for (const word of text.split(/\s+/).filter(Boolean)) {
    let remaining = word.length;
    if (column > 0 && column + 1 + remaining > width) {
      lines.push({ style, indent, words });
      words = [];
      column = 0;
    }
    while (remaining > width) {
      words.push([column, width - column]);
      remaining -= width - column;
      lines.push({ style, indent, words });
      words = [];
      column = 0;
    }
    const start = column === 0 ? 0 : column + 1;
    words.push([start, remaining]);
    column = start + remaining;
  }
  lines.push({ style, indent, words });
  return lines;
}

function wordSpans(text: string): [number, number][] {
  const spans: [number, number][] = [];
  const pattern = /\S+/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) spans.push([match.index, match[0].length]);
  return spans;
}
