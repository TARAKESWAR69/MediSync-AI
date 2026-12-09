import React from "react";

interface ListItemNode {
  indent: number;
  text: string;
  children: ListItemNode[];
}

type BlockNode =
  | { type: "heading"; level: number; text: string }
  | { type: "code"; text: string }
  | { type: "quote"; lines: string[] }
  | { type: "list"; ordered: boolean; items: ListItemNode[] }
  | { type: "paragraph"; lines: string[] };

function cleanUnmatchedMarkers(text: string): string {
  // Remove any leftover unmatched bold markers (e.g., from truncated responses)
  return text.replace(/\*\*/g, "");
}

function renderInline(text: string, keyPrefix = "md"): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let remaining = text;
  let idx = 0;

  // Matches: [label](url) | `code` | ***bolditalic*** | **bold** | __bold__ | *italic* | _italic_ | ~~strike~~
  const tokenRegex =
    /(\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|`([^`]+)`|\*\*\*(.+?)\*\*\*|\*\*(.+?)\*\*|__(.+?)__|(?<!\*)\*(?!\s)(.+?)(?<!\s)\*(?!\*)|(?<![\w])_(?!\s)(.+?)(?<!\s)_(?![\w])|~~(.+?)~~)/;

  while (remaining.length > 0) {
    const match = tokenRegex.exec(remaining);
    if (!match) {
      nodes.push(cleanUnmatchedMarkers(remaining));
      break;
    }

    if (match.index > 0) {
      nodes.push(cleanUnmatchedMarkers(remaining.slice(0, match.index)));
    }

    const key = `${keyPrefix}-${idx++}`;
    if (match[2] !== undefined && match[3] !== undefined) {
      nodes.push(
        <a
          key={key}
          href={match[3]}
          target="_blank"
          rel="noopener noreferrer"
          className="underline text-[var(--accent-text)] hover:opacity-80"
        >
          {renderInline(match[2], `${key}-a`)}
        </a>
      );
    } else if (match[4] !== undefined) {
      nodes.push(
        <code
          key={key}
          className="rounded bg-[var(--bg-surface-muted)] px-1 py-0.5 font-mono text-[11px]"
        >
          {match[4]}
        </code>
      );
    } else if (match[5] !== undefined) {
      nodes.push(
        <strong key={key} className="font-semibold text-[var(--text-primary)]">
          <em className="italic">{renderInline(match[5], `${key}-bi`)}</em>
        </strong>
      );
    } else if (match[6] !== undefined) {
      nodes.push(
        <strong key={key} className="font-semibold text-[var(--text-primary)]">
          {renderInline(match[6], `${key}-b`)}
        </strong>
      );
    } else if (match[7] !== undefined) {
      nodes.push(
        <strong key={key} className="font-semibold text-[var(--text-primary)]">
          {renderInline(match[7], `${key}-bu`)}
        </strong>
      );
    } else if (match[8] !== undefined) {
      nodes.push(
        <em key={key} className="italic">
          {renderInline(match[8], `${key}-i`)}
        </em>
      );
    } else if (match[9] !== undefined) {
      nodes.push(
        <em key={key} className="italic">
          {renderInline(match[9], `${key}-iu`)}
        </em>
      );
    } else if (match[10] !== undefined) {
      nodes.push(
        <del key={key} className="line-through opacity-75">
          {renderInline(match[10], `${key}-s`)}
        </del>
      );
    }

    remaining = remaining.slice(match.index + match[0].length);
  }

  return nodes;
}

function buildNestedList(rawItems: { indent: number; text: string }[]): ListItemNode[] {
  const roots: ListItemNode[] = [];
  const stack: ListItemNode[] = [];

  for (const raw of rawItems) {
    const node: ListItemNode = { indent: raw.indent, text: raw.text, children: [] };
    while (stack.length > 0 && stack[stack.length - 1].indent >= node.indent) {
      stack.pop();
    }
    if (stack.length === 0) {
      roots.push(node);
    } else {
      stack[stack.length - 1].children.push(node);
    }
    stack.push(node);
  }

  return roots;
}

function parseBlocks(markdown: string): BlockNode[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks: BlockNode[] = [];
  let i = 0;

  const ulRe = /^(\s*)(?:[-*•◦])\s+(.*)$/;
  const olRe = /^(\s*)\d+[.)]\s+(.*)$/;
  const headingRe = /^\s*(#{1,6})\s+(.*)$/;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Fenced code block
    if (line.trim().startsWith("```")) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: "code", text: codeLines.join("\n") });
      continue;
    }

    // Heading
    const hMatch = headingRe.exec(line);
    if (hMatch) {
      blocks.push({ type: "heading", level: hMatch[1].length, text: hMatch[2].trim() });
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      i += 1;
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i += 1;
      }
      blocks.push({ type: "quote", lines: quoteLines });
      continue;
    }

    // Unordered or ordered list
    const ulMatch = ulRe.exec(line);
    const olMatch = olRe.exec(line);
    if (ulMatch || olMatch) {
      const ordered = Boolean(olMatch && !ulMatch);
      const rawItems: { indent: number; text: string }[] = [];
      while (i < lines.length) {
        const cur = lines[i];
        if (!cur.trim()) {
          // Peek next line to keep single-blank-line separated list together if same list kind continues
          const next = lines[i + 1];
          if (next && (ordered ? olRe.test(next) : ulRe.test(next))) {
            i += 1;
            continue;
          }
          break;
        }
        const m = ordered ? olRe.exec(cur) : ulRe.exec(cur);
        if (m) {
          rawItems.push({ indent: m[1].length, text: m[2].trim() });
          i += 1;
        } else if (/^\s{2,}\S/.test(cur) && rawItems.length > 0 && !ulRe.test(cur) && !olRe.test(cur)) {
          rawItems[rawItems.length - 1].text += ` ${cur.trim()}`;
          i += 1;
        } else {
          break;
        }
      }
      blocks.push({ type: "list", ordered, items: buildNestedList(rawItems) });
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith("```") &&
      !headingRe.test(lines[i]) &&
      !ulRe.test(lines[i]) &&
      !olRe.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i])
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    blocks.push({ type: "paragraph", lines: paraLines });
  }

  return blocks;
}

function renderListItems(
  items: ListItemNode[],
  ordered: boolean,
  keyPrefix: string
): React.ReactNode {
  const ListTag = ordered ? "ol" : "ul";
  return (
    <ListTag
      className={
        ordered
          ? "list-decimal pl-5 space-y-1"
          : "list-disc pl-4 space-y-1 marker:text-[var(--accent-primary)]"
      }
    >
      {items.map((item, idx) => {
        const itemKey = `${keyPrefix}-li-${idx}`;
        return (
          <li key={itemKey} className="leading-relaxed">
            <span>{renderInline(item.text, itemKey)}</span>
            {item.children.length > 0 && (
              <div className="mt-1">
                {renderListItems(item.children, false, `${itemKey}-sub`)}
              </div>
            )}
          </li>
        );
      })}
    </ListTag>
  );
}

export function MarkdownText({
  text,
  className = "",
}: {
  text: string;
  className?: string;
}) {
  const blocks = parseBlocks(text || "");

  return (
    <div className={`space-y-2 text-xs leading-relaxed ${className}`}>
      {blocks.map((block, idx) => {
        const key = `blk-${idx}`;
        if (block.type === "heading") {
          const sizeClass =
            block.level <= 2
              ? "text-sm font-bold text-[var(--text-primary)] pt-0.5"
              : "text-xs font-bold text-[var(--text-primary)] pt-0.5";
          return (
            <p key={key} className={sizeClass}>
              {renderInline(block.text, key)}
            </p>
          );
        }
        if (block.type === "code") {
          return (
            <pre
              key={key}
              className="overflow-x-auto rounded-md bg-[var(--bg-surface-muted)] p-2 font-mono text-[11px]"
            >
              {block.text}
            </pre>
          );
        }
        if (block.type === "quote") {
          return (
            <blockquote
              key={key}
              className="border-l-2 border-[var(--accent-primary)] pl-2.5 text-[var(--text-secondary)] italic"
            >
              {block.lines.map((ln, lIdx) => (
                <p key={`${key}-q-${lIdx}`}>{renderInline(ln, `${key}-q-${lIdx}`)}</p>
              ))}
            </blockquote>
          );
        }
        if (block.type === "list") {
          return (
            <div key={key}>
              {renderListItems(block.items, block.ordered, key)}
            </div>
          );
        }
        return (
          <p key={key} className="leading-relaxed">
            {block.lines.map((ln, lIdx) => (
              <React.Fragment key={`${key}-p-${lIdx}`}>
                {lIdx > 0 && <br />}
                {renderInline(ln, `${key}-p-${lIdx}`)}
              </React.Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}
