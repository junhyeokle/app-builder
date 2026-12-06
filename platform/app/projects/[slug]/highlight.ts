import Prism from 'prismjs';
// Order matters: markup and typescript must be registered before jsx/tsx,
// which extend them.
import 'prismjs/components/prism-markup';
import 'prismjs/components/prism-clike';
import 'prismjs/components/prism-javascript';
import 'prismjs/components/prism-typescript';
import 'prismjs/components/prism-jsx';
import 'prismjs/components/prism-tsx';
import 'prismjs/components/prism-json';
import 'prismjs/components/prism-css';
import 'prismjs/components/prism-sql';
import 'prismjs/components/prism-markdown';

const BY_EXTENSION: Record<string, string> = {
  '.ts': 'typescript',
  '.tsx': 'tsx',
  '.js': 'javascript',
  '.jsx': 'jsx',
  '.json': 'json',
  '.css': 'css',
  '.sql': 'sql',
  '.md': 'markdown',
};

export function languageFor(path: string): string {
  const dot = path.lastIndexOf('.');
  return (dot >= 0 && BY_EXTENSION[path.slice(dot).toLowerCase()]) || 'typescript';
}

// Returns HTML with Prism's <span class="token ..."> markup. Colours for
// those classes are in TOKEN_CSS below rather than in globals.css, so the
// panel cannot end up rendering uncoloured because a stylesheet was cached.
export function highlight(code: string, language: string): string {
  const grammar = Prism.languages[language] ?? Prism.languages.typescript;
  return Prism.highlight(code, grammar, language);
}

// Splits Prism's output into one HTML string per source line, re-opening any
// tag that spans the break.
//
// Needed because the panel soft-wraps long lines (so nothing is ever cut off
// at the right edge) while still showing line numbers and a hanging indent -
// both of which need each source line to be its own element. Splitting the
// HTML naively on "\n" would tear tokens that legitimately span lines, such
// as block comments and template literals, leaving unbalanced markup.
//
// Prism only ever emits <span>, so closing with </span> is sufficient.
export function toLines(html: string): string[] {
  const lines: string[] = [];
  const open: string[] = [];
  let current = '';

  for (const piece of html.match(/<[^>]+>|[^<]+/g) ?? []) {
    if (piece.startsWith('<')) {
      current += piece;
      if (piece.startsWith('</')) open.pop();
      else if (!piece.endsWith('/>')) open.push(piece);
      continue;
    }
    const parts = piece.split('\n');
    parts.forEach((part, i) => {
      if (i > 0) {
        current += '</span>'.repeat(open.length);
        lines.push(current);
        current = open.join('');
      }
      current += part;
    });
  }

  lines.push(current);
  return lines;
}

// A dark palette in the same family as the editors this is meant to resemble.
export const TOKEN_CSS = `
.code-view .token.comment,
.code-view .token.prolog,
.code-view .token.cdata { color: #6b7089; font-style: italic; }
.code-view .token.punctuation { color: #9aa0b4; }
.code-view .token.property,
.code-view .token.tag,
.code-view .token.constant,
.code-view .token.symbol,
.code-view .token.deleted { color: #e06c91; }
.code-view .token.boolean,
.code-view .token.number { color: #e5a663; }
.code-view .token.selector,
.code-view .token.attr-name,
.code-view .token.string,
.code-view .token.char,
.code-view .token.builtin,
.code-view .token.inserted { color: #a3d08a; }
.code-view .token.operator,
.code-view .token.entity,
.code-view .token.url { color: #78c2d8; }
.code-view .token.atrule,
.code-view .token.attr-value,
.code-view .token.keyword { color: #c69bf0; }
.code-view .token.function,
.code-view .token.class-name { color: #76b6f5; }
.code-view .token.regex,
.code-view .token.important,
.code-view .token.variable { color: #e5a663; }
.code-view .token.important,
.code-view .token.bold { font-weight: 700; }
.code-view .token.italic { font-style: italic; }
`;
