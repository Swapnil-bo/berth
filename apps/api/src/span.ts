export type TripStop = { code: string; seq: number };
export type Span = { fromSeq: number; toSeq: number; range: string };

/** Half-open [from, to): A->B and B->D are adjacent, so they never overlap. */
export function spanFor(stops: TripStop[], from: string, to: string): Span | null {
  const fromSeq = stops.find((s) => s.code === from)?.seq;
  const toSeq = stops.find((s) => s.code === to)?.seq;
  if (fromSeq === undefined || toSeq === undefined || fromSeq >= toSeq) return null;
  return { fromSeq, toSeq, range: `[${fromSeq},${toSeq})` };
}
