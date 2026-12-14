import { createLowlight } from 'lowlight';
import bash from 'highlight.js/lib/languages/bash';
import css from 'highlight.js/lib/languages/css';
import diff from 'highlight.js/lib/languages/diff';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import go from 'highlight.js/lib/languages/go';
import ini from 'highlight.js/lib/languages/ini';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import markdown from 'highlight.js/lib/languages/markdown';
import python from 'highlight.js/lib/languages/python';
import rust from 'highlight.js/lib/languages/rust';
import shell from 'highlight.js/lib/languages/shell';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';

/**
 * Syntax highlighting, at the size a phone should pay for it.
 *
 * `rehype-highlight` statically imports lowlight's `common` bundle — 37 languages,
 * 179 kB of the app's JavaScript — and passing it a shorter list does not help,
 * because that import is in its module body and cannot be tree-shaken. So we do the
 * two things it does (register languages, decorate `pre > code`) against the
 * languages that actually turn up in this console's transcripts.
 *
 * Adding a language is one import plus one line below. Anything not registered
 * renders as plain text — the same thing `rehype-highlight` does, since its
 * language detection is off by default.
 */
const lowlight = createLowlight({
  bash,
  css,
  diff,
  dockerfile,
  go,
  ini,
  java,
  javascript,
  json,
  markdown,
  python,
  rust,
  shell,
  sql,
  typescript,
  xml,
  yaml,
});

interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

function textOf(node: HastNode): string {
  if (node.type === 'text') return node.value ?? '';
  return (node.children ?? []).map(textOf).join('');
}

function classesOf(node: HastNode): string[] {
  const raw = node.properties?.className;
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw === 'string') return raw.split(/\s+/);
  return [];
}

/** rehype plugin: colour every fenced block whose language we registered. */
export function rehypeHighlightLite() {
  return (tree: HastNode): void => {
    const walk = (node: HastNode, parent: HastNode | null): void => {
      if (node.tagName === 'code' && parent?.tagName === 'pre') {
        const lang = classesOf(node)
          .find((c) => c.startsWith('language-'))
          ?.slice('language-'.length);
        if (lang && lowlight.registered(lang)) {
          const text = textOf(node);
          if (text) {
            const result = lowlight.highlight(lang, text) as unknown as { children: HastNode[] };
            node.children = result.children;
            node.properties = { ...node.properties, className: ['hljs', `language-${lang}`] };
          }
        }
        return; // never descend into a code block
      }
      for (const child of node.children ?? []) walk(child, node);
    };
    walk(tree, null);
  };
}
