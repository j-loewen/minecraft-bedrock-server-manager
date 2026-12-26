/**
 * JSON as add-on authors write it and Minecraft accepts it: with comments, commas before a closing
 * bracket and a byte order mark.
 */
export function parseLooseJson(text: string): unknown {
  // Strings are matched first, so that nothing inside them is touched.
  const plain = text
    .replace(/^\uFEFF/, '')
    .replace(/("(?:[^"\\]|\\[\s\S])*")|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g, (_, string: string | undefined) => string ?? ' ')
    .replace(/("(?:[^"\\]|\\[\s\S])*")|,(?=\s*[}\]])/g, (_, string: string | undefined) => string ?? '');
  return JSON.parse(plain);
}
