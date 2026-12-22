/** Split into lines with their offset in `raw`; offsets stay correct for CRLF files. */
export function linesWithOffsets(raw: string): { line: string; start: number }[] {
  let cursor = 0;
  return raw.split("\n").map((text) => {
    const start = cursor;
    cursor += text.length + 1;
    return { line: text.endsWith("\r") ? text.slice(0, -1) : text, start };
  });
}
