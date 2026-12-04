// J13PS Homebrew — autoload.txt editor (pure text in, text out).
//
// Format used by itsPLK's autoloaders (Lua, Y2JB, BD-JB) and their
// derivatives: one payload file name per line (case-sensitive), "!1000"
// waits 1000 ms before the next payload, "@..." lines are directives
// (e.g. @sync), "#" lines are comments. Kernel exploits and elfldr are
// loaded by the autoloader itself and do not belong in the file.
//
// The editor keeps every line it does not own exactly as it was.

export const NEVER_AUTOLOAD = /^(elfldr|umtx|lapse|kexp)[^/]*\.(elf|bin)$/i;

export function parseAutoload(text) {
  return String(text || '').replace(/\r\n/g, '\n').split('\n').map(line => {
    const trimmed = line.trim();
    if (!trimmed) return {type: 'blank', raw: line};
    if (trimmed.startsWith('#')) return {type: 'comment', raw: line};
    if (trimmed.startsWith('!')) return {type: 'wait', raw: line, ms: Number(trimmed.slice(1)) || 0};
    if (trimmed.startsWith('@')) return {type: 'directive', raw: line};
    return {type: 'payload', raw: line, name: trimmed};
  });
}

export function serializeAutoload(lines) {
  const text = lines.map(line => line.raw).join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '');
  return text.endsWith('\n') || !text ? text : `${text}\n`;
}

/** Payload names in load order. */
export function autoloadOrder(lines) {
  return lines.filter(line => line.type === 'payload').map(line => line.name);
}

/** The wait line directly before a payload, if any (it belongs to that payload). */
function ownWait(lines, index) {
  return index > 0 && lines[index - 1].type === 'wait' ? index - 1 : -1;
}

export function addToAutoload(lines, name, waitMs = 1000) {
  if (NEVER_AUTOLOAD.test(name)) throw new Error(`${name} is loaded by the autoloader itself; it does not go in autoload.txt.`);
  if (autoloadOrder(lines).includes(name)) return lines;
  const next = lines.filter((line, index) => !(line.type === 'blank' && index === lines.length - 1));
  if (waitMs > 0) next.push({type: 'wait', raw: `!${waitMs}`, ms: waitMs});
  next.push({type: 'payload', raw: name, name});
  return next;
}

export function removeFromAutoload(lines, name) {
  const index = lines.findIndex(line => line.type === 'payload' && line.name === name);
  if (index < 0) return lines;
  const wait = ownWait(lines, index);
  return lines.filter((_, i) => i !== index && i !== wait);
}

/** Moves a payload (with its own wait line) one place earlier (-1) or later (+1). */
export function moveInAutoload(lines, name, step) {
  const blocks = [];
  let pending = [];
  for (const line of lines) {
    pending.push(line);
    if (line.type === 'payload') { blocks.push({name: line.name, lines: pending}); pending = []; }
  }
  const tail = pending;
  const at = blocks.findIndex(block => block.name === name);
  const to = at + step;
  if (at < 0 || to < 0 || to >= blocks.length) return lines;
  [blocks[at], blocks[to]] = [blocks[to], blocks[at]];
  return [...blocks.flatMap(block => block.lines), ...tail];
}
