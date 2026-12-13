import { lineChanges } from './diff';

/** Which source glyph supplies the text show (and hence graphics state)
 * of each output cluster. The diff uses UTF-16 offsets, while one PDF
 * code can label several letters or a supplementary character.
 *
 * Keep unchanged text and same-length corrections in their own shows.
 * A rewritten span inherits its first letter's paint. Insertions follow
 * the preceding letter, or the first one at the beginning of a line. */
export function reflowShowOwners(source: readonly string[], output: readonly string[]): number[] {
  const before = source.join(''), after = output.join('');
  const owners = new Uint32Array(before.length);
  let offset = 0;
  for (const [i, label] of source.entries()) {
    owners.fill(i, offset, offset + label.length);
    offset += label.length;
  }
  const placed = new Uint32Array(after.length);
  let old = 0, next = 0;
  for (const { start, end, replacement } of lineChanges(before, after)) {
    if (replacement.length === end - start) continue;
    placed.set(owners.subarray(old, start), next);
    next += start - old;
    const anchor = start === end && start > 0 ? start - 1 : start;
    placed.fill(owners[anchor]!, next, next + replacement.length);
    next += replacement.length;
    old = end;
  }
  placed.set(owners.subarray(old), next);
  offset = 0;
  return output.map(label => {
    const index = placed[offset]!;
    offset += label.length;
    return index;
  });
}
