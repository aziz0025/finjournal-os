/**
 * Clean rendering blocks for AI replies (v11.1), especially the
 * offline summary. The backend may send markdown-ish text (bullets,
 * bold, headings); the chat renders plain paragraphs and real lists
 * instead of raw "- item" / "**bold**" lines. Pure and unit-tested.
 *
 * Returns [{type:'paragraph', text} | {type:'list', items:[...]}].
 */
export function aiReplyBlocks(text) {
  const clean = (line) => String(line)
    .replace(/^#{1,6}\s+/, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .trim();
  const blocks = [];
  let list = null;
  let para = [];
  const flushPara = () => {
    if (para.length) blocks.push({ type: 'paragraph', text: para.join(' ') });
    para = [];
  };
  const flushList = () => {
    if (list?.length) blocks.push({ type: 'list', items: list });
    list = null;
  };
  for (const raw of String(text ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    const bullet = raw.match(/^\s*(?:[-*•·]|\d+[.)])\s+(.*)$/);
    if (bullet) {
      flushPara();
      const item = clean(bullet[1]);
      if (item) (list ||= []).push(item);
      continue;
    }
    const line = clean(raw);
    if (!line) { flushPara(); flushList(); continue; }
    flushList();
    para.push(line);
  }
  flushPara(); flushList();
  return blocks;
}
