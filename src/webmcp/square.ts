const COLUMNS = ["A", "B", "C", "D", "E", "F", "G", "H"] as const;
type Column = (typeof COLUMNS)[number];
type Row = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

/** Column letter A-H is engine column 0-7; row number 1-8 is engine row 0-7. */
export type Square = `${Column}${Row}`;
export type NonEmptySquares = readonly [Square, ...Square[]];

const SQUARE_PATTERN = /^[A-H][1-8]$/;

export function indexToSquare(index: number): Square {
  if (!Number.isInteger(index) || index < 0 || index > 63) throw new RangeError(`No square at index ${index}.`);
  return `${COLUMNS[index % 8]}${(Math.floor(index / 8) + 1) as Row}`;
}

export function squareToIndex(square: Square): number {
  return (Number(square[1]) - 1) * 8 + (square.charCodeAt(0) - 65);
}

export function parseSquare(value: unknown): Square | null {
  return typeof value === "string" && SQUARE_PATTERN.test(value) ? (value as Square) : null;
}

export function nonEmpty(squares: readonly Square[]): NonEmptySquares | null {
  return squares.length ? (squares as NonEmptySquares) : null;
}

export const ALL_SQUARES = Array.from({ length: 64 }, (_, index) => indexToSquare(index)) as unknown as NonEmptySquares;
