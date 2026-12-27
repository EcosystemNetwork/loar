/**
 * Join blocks of text into prompt parts of at most `maxChars`. `sanitizePrompt`
 * keeps 10,000 characters per part and drops the rest without saying so.
 */
export function toParts(heading: string, blocks: string[], maxChars = 9_000): string[] {
  const parts: string[] = [];
  let current = heading;
  for (const block of blocks) {
    if (current.length + block.length + 2 > maxChars) {
      parts.push(current);
      current = `${heading} (continued)`;
    }
    current += `\n\n${block}`;
  }
  parts.push(current);
  return parts;
}
