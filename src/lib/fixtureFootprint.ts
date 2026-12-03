import { DEFAULT_MODE_NAME } from '@/constants/fixtures';

/** The number of channels in one DMX universe. */
const DMX_UNIVERSE_SIZE = 512;

/** One mode of a fixture definition, as listed in a model picker. */
export interface FixtureModeOption {
  id: string;
  name: string;
  channelCount: number;
}

/**
 * Finds the mode a fixture is using now. A fixture stores its mode's name,
 * not its ID, so this matches by exact name within its definition's modes.
 *
 * - If several modes share the name, the one with the fixture's channel count
 *   wins, then the first.
 * - {@link DEFAULT_MODE_NAME} is also the backend's "no mode" value, so it
 *   only matches a mode that has the fixture's channel count.
 */
export function findCurrentMode(
  modes: readonly FixtureModeOption[],
  fixture: { modeName?: string | null; channelCount?: number | null },
): FixtureModeOption | undefined {
  const { modeName, channelCount } = fixture;
  if (!modeName) return undefined;

  const sameName = modes.filter((mode) => mode.name === modeName);
  const sameCount = sameName.find((mode) => mode.channelCount === channelCount);
  if (modeName === DEFAULT_MODE_NAME) return sameCount;
  return sameCount ?? sameName[0];
}

/** The parts of a fixture that decide which DMX channels it occupies. */
export interface PatchedFixture {
  id: string;
  name: string;
  universe: number;
  startChannel: number;
  channelCount?: number | null;
}

/** How many channels a fixture occupies: its channel count, but at least 1. */
export function patchedFootprint(fixture: { channelCount?: number | null }): number {
  return fixture.channelCount || 1;
}

/** Finds the first fixture that uses any of the given channels. */
export function findOverlappingFixture<T extends PatchedFixture>(
  fixtures: readonly T[],
  universe: number,
  start: number,
  channelCount: number,
): T | null {
  const end = start + channelCount - 1;
  const overlapping = fixtures.find(
    (fixture) =>
      fixture.universe === universe &&
      start <= fixture.startChannel + patchedFootprint(fixture) - 1 &&
      end >= fixture.startChannel,
  );
  return overlapping ?? null;
}

/**
 * Finds the lowest start channel in a universe with `channelCount` free
 * channels in a row, or -1 if there is none.
 */
export function findNextAvailableChannel(
  fixtures: readonly PatchedFixture[],
  universe: number,
  channelCount: number,
): number {
  const inUniverse = fixtures
    .filter((fixture) => fixture.universe === universe)
    .sort((a, b) => a.startChannel - b.startChannel);

  let nextFree = 1;
  for (const fixture of inUniverse) {
    if (nextFree + channelCount <= fixture.startChannel) return nextFree;
    // Keep the furthest end so far: a short fixture can be patched inside a
    // longer one.
    const end = fixture.startChannel + patchedFootprint(fixture) - 1;
    nextFree = Math.max(nextFree, end + 1);
  }
  return nextFree + channelCount - 1 <= DMX_UNIVERSE_SIZE ? nextFree : -1;
}
