/**
 * Serialise a JS number[] into the text literal pgvector accepts, e.g.
 * [0.12,-0.03,...]. We bind it as text and cast with `::vector` in SQL, which
 * avoids taking on an extra pgvector client dependency.
 */
export function toVectorLiteral(vec: number[]): string {
  return `[${vec.join(',')}]`;
}
