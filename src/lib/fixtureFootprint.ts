import { DEFAULT_MODE_NAME } from '@/constants/fixtures';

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
