import { useAppearance } from '@/lib/appearance';
import githubDark from 'highlight.js/styles/github-dark.css?inline';
import githubLight from 'highlight.js/styles/github.css?inline';

/**
 * Fenced code (chat, file preview, the Config editor) needs highlight.js
 * colours that match the resolved theme, not a black slab on a light page
 * (US-9). `main.tsx` used to statically import `github-dark.css`, which is
 * dark-only; this swaps the whole sheet at runtime instead. Rendered once in
 * `App`. Only the `<style>` tag's text changes on a theme switch — existing
 * markdown is never re-rendered, and `.md pre code.hljs` (index.css) strips
 * this sheet's own background so a block still looks like the rest of the card.
 */
export default function CodeTheme() {
  const { resolved } = useAppearance();
  return <style>{resolved === 'dark' ? githubDark : githubLight}</style>;
}
