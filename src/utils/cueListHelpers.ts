/**
 * Utility functions for cue list operations
 */

/**
 * Converts a cue index that might be null or undefined to a local state index.
 * Returns -1 for null/undefined values, which represents "no cue selected" state.
 *
 * @param index - The cue index from the API (can be null, undefined, or number)
 * @returns A number representing the local state index (-1 for no selection)
 */
export const convertCueIndexForLocalState = (index: number | null | undefined): number => {
  return index !== undefined && index !== null ? index : -1;
};

/**
 * Rounds a number to a specific decimal precision to avoid floating-point issues.
 *
 * @param num - The number to round
 * @param precision - Number of decimal places
 * @returns The rounded number
 */
const roundToPrecision = (num: number, precision: number): number => {
  const factor = Math.pow(10, precision);
  return Math.round(num * factor) / factor;
};

/**
 * Calculates the next cue number when inserting a new cue after a given cue.
 * This handles floating-point precision issues and finds a clean number that
 * fits between the current cue and the next one.
 *
 * Examples:
 * - Current: 1, Next: 2 → Returns 1.1
 * - Current: 1.1, Next: 2 → Returns 1.2
 * - Current: 1.9, Next: 2 → Returns 1.91
 * - Current: 1.99, Next: 2 → Returns 1.991
 * - Current: 1.1, Next: 1.2 → Returns 1.11
 *
 * @param currentCueNumber - The cue number being duplicated/inserted after
 * @param allCueNumbers - Array of all existing cue numbers in the cue list
 * @returns A new cue number that fits after the current one
 */
export const calculateNextCueNumber = (
  currentCueNumber: number,
  allCueNumbers: number[]
): number => {
  // Sort and find the next cue number that is greater than current
  const sortedNumbers = [...allCueNumbers].sort((a, b) => a - b);
  const nextCueNumber = sortedNumbers.find((n) => n > currentCueNumber) ?? null;

  // If no next cue, just add 1
  if (nextCueNumber === null) {
    return roundToPrecision(currentCueNumber + 1, 4);
  }

  // Try increments: 0.1, 0.01, 0.001, 0.0001
  const increments = [0.1, 0.01, 0.001, 0.0001];

  for (const increment of increments) {
    // Determine precision based on the increment (0.1 → 1 decimal, 0.01 → 2, etc.)
    const precision = Math.round(-Math.log10(increment));
    const candidate = roundToPrecision(currentCueNumber + increment, precision);

    if (candidate < nextCueNumber) {
      return candidate;
    }
  }

  // Helper to check if a value would collide with an existing cue number
  const isCollision = (value: number): boolean => {
    const rounded = roundToPrecision(value, 4);
    return allCueNumbers.some((n) => roundToPrecision(n, 4) === rounded);
  };

  // Fallback: try midpoint between current and next (very tight space)
  const midpoint = (currentCueNumber + nextCueNumber) / 2;
  const midpointRounded = roundToPrecision(midpoint, 4);

  if (!isCollision(midpointRounded)) {
    return midpointRounded;
  }

  // If midpoint collides, search for the smallest available gap at 4-decimal precision
  const step = 0.0001;
  let candidate = currentCueNumber + step;

  while (candidate < nextCueNumber) {
    const roundedCandidate = roundToPrecision(candidate, 4);

    if (
      roundedCandidate > roundToPrecision(currentCueNumber, 4) &&
      roundedCandidate < roundToPrecision(nextCueNumber, 4) &&
      !isCollision(roundedCandidate)
    ) {
      return roundedCandidate;
    }

    // Increment and re-round to avoid accumulating floating-point error
    candidate = roundToPrecision(candidate + step, 4);
  }

  // No unique cue number could be found in the available range
  throw new Error(
    `Unable to calculate a unique cue number between ${currentCueNumber} and ${nextCueNumber}.`
  );
};

// Trailing " (2)", " (copy)" and " copy" suffixes left by earlier duplications
const COPY_SUFFIX = /(\s+(\(\d{1,3}\)|\(copy\)|copy))+$/i;

/**
 * Names a duplicate "<base> (<n>)", where base is the source name without its
 * copy suffixes and n is one more than the highest existing "<base> (n)".
 * The first copy is (2) and gaps are not filled. lacylights-go names duplicated
 * looks by the same rules.
 *
 * @param sourceName - Name of the item being duplicated
 * @param existingNames - Names the copy is numbered against
 * @returns The name for the copy
 */
export const getDuplicateName = (
  sourceName: string,
  existingNames: string[]
): string => {
  const base = sourceName.replace(COPY_SUFFIX, '') || sourceName.trim();

  // The base is compared as plain text: it may contain regex characters
  const highest = existingNames.reduce((max, name) => {
    if (!name.startsWith(base)) return max;
    const match = /^ \((\d{1,3})\)$/.exec(name.slice(base.length));
    return match ? Math.max(max, Number(match[1])) : max;
  }, 1);

  return `${base} (${highest + 1})`;
};
