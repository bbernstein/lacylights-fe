import type { ApolloClient } from '@apollo/client';
import { GET_PROJECT_FIXTURE_IDS } from '@/graphql/fixtures';
import { GET_LOOK } from '@/graphql/looks';

/**
 * Helpers for saving a look when one of its fixtures may have been deleted
 * elsewhere (another tab, another user, undo). Used by both look editors.
 */

/** The save worked, but left out deleted fixtures. */
export const DELETED_FIXTURES_NOTICE =
  'Some fixtures were deleted elsewhere, so they were left out of this save.';

/** The server rejected the save, probably because of a deleted fixture. */
export const DELETED_FIXTURES_ERROR =
  'The look was not saved: a fixture may have been deleted elsewhere. Your edits are kept. Save again.';

/** The save worked, but the saved look could not be loaded. */
export const RELOAD_FAILED_ERROR =
  'The look was saved, but could not be loaded again. Fixtures that were deleted elsewhere were left out.';

/** Shown after the server rejected a save because of deleted fixtures. */
export const STALE_FIXTURES_ERROR =
  'Some fixtures in this look were deleted elsewhere; they were removed — save again';

/** Shown after a successful save that left out deleted fixtures. */
export const STALE_FIXTURES_NOTICE =
  'Some fixtures in this look were deleted elsewhere; they were removed.';

const DEFAULT_SAVE_ERROR = 'Failed to save look';

/**
 * Server texts that can mean "this look refers to a fixture that no longer exists".
 * lacylights-go sends "failed to update look and replace its fixture values: ...
 * FOREIGN KEY constraint failed ..." today, and "fixture not found: <id>" later
 * (lacylights-go#142).
 */
const MISSING_FIXTURE_PATTERNS = [/FOREIGN KEY constraint failed/i, /fixture not found/i];

/**
 * Result of the last look save. `error`: the save failed (role="alert").
 * `notice`: the save worked but left out deleted fixtures (role="status").
 */
export interface SaveMessage {
  kind: 'error' | 'notice';
  text: string;
}

/** The parts of an ApolloError (or a plain Error) that these helpers read. */
interface ErrorParts {
  message?: string;
  graphQLErrors?: readonly { message?: string }[];
  networkError?: { message?: string } | null;
}

function toErrorParts(error: unknown): ErrorParts {
  return typeof error === 'object' && error !== null ? (error as ErrorParts) : {};
}

/** True if a failed `updateLook` may be caused by a deleted fixture. */
export function isMissingFixtureError(error: unknown): boolean {
  const { message, graphQLErrors } = toErrorParts(error);
  const texts = [message, ...(graphQLErrors ?? []).map((graphQLError) => graphQLError.message)];
  return texts.some(
    (text) => text !== undefined && MISSING_FIXTURE_PATTERNS.some((pattern) => pattern.test(text))
  );
}

/** Text to show the user for a failed save. */
export function getSaveErrorMessage(error: unknown): string {
  if (isMissingFixtureError(error)) return DELETED_FIXTURES_ERROR;
  const { message, graphQLErrors, networkError } = toErrorParts(error);
  const graphQLMessage = graphQLErrors?.[0]?.message;
  if (graphQLMessage) return graphQLMessage;
  if (networkError?.message) return `Network error: ${networkError.message}`;
  return message || DEFAULT_SAVE_ERROR;
}

/**
 * Current fixture IDs from the server; null when they cannot be determined.
 * An empty set is a real answer: the project has no fixtures. Never rejects.
 */
export async function fetchProjectFixtureIds(
  client: ApolloClient<object>,
  projectId: string | null | undefined
): Promise<Set<string> | null> {
  if (!projectId) return null;
  try {
    const { data } = await client.query<{
      project: { id: string; fixtures: { id: string }[] } | null;
    }>({
      query: GET_PROJECT_FIXTURE_IDS,
      variables: { projectId },
      fetchPolicy: 'no-cache',
      // Never share the answer of a check that started earlier.
      context: { queryDeduplication: false },
    });
    if (!data?.project) return null;
    return new Set(data.project.fixtures.map((fixture) => fixture.id));
  } catch {
    // The check must never block a save, so a failed query means "unknown".
    return null;
  }
}

/**
 * Split values into those whose fixture still exists and the IDs of the rest.
 * `currentIds === null` keeps everything.
 */
export function splitByCurrentFixtures<T extends { fixtureId: string }>(
  values: readonly T[],
  currentIds: Set<string> | null
): { kept: T[]; droppedIds: string[] } {
  const kept: T[] = [];
  const droppedIds: string[] = [];
  for (const value of values) {
    if (currentIds === null || currentIds.has(value.fixtureId)) {
      kept.push(value);
    } else {
      droppedIds.push(value.fixtureId);
    }
  }
  return { kept, droppedIds };
}

/**
 * The fixture values to send: those whose fixture still exists, in the same order.
 * `undefined` means "do not touch the look's values": leaving out deleted fixtures
 * must never be the only reason why a save empties a look. If the user removed a
 * fixture that still exists, an empty look is what they asked for.
 */
export function leaveOutDeletedFixtures<T extends { fixtureId: string }>(
  values: readonly T[],
  currentIds: Set<string> | null,
  removedByUser: ReadonlySet<string>
): { fixtureValues: T[] | undefined; droppedIds: string[] } {
  const { kept, droppedIds } = splitByCurrentFixtures(values, currentIds);
  const userEmptiedLook = Array.from(removedByUser).some((id) => currentIds?.has(id));
  const onlyDeletedLeft = kept.length === 0 && droppedIds.length > 0 && !userEmptiedLook;
  return { fixtureValues: onlyDeletedLeft ? undefined : kept, droppedIds };
}

/** The parts of a look's fixture value that are needed to detect edits. */
interface LookValue {
  fixture: { id: string };
  channels?: readonly { offset: number; value: number }[] | null;
}

/** Remove deleted fixtures from a look; the same object if there is nothing to remove. */
export function withoutDeletedFixtures<L extends { fixtureValues: LookValue[] } | null | undefined>(
  look: L,
  deletedIds: ReadonlySet<string>
): L {
  if (!look?.fixtureValues.some((value) => deletedIds.has(value.fixture.id))) return look;
  return {
    ...look,
    fixtureValues: look.fixtureValues.filter((value) => !deletedIds.has(value.fixture.id)),
  };
}

/**
 * Look values of fixtures that a recovery removed but that exist again, for
 * example because the deletion was undone. A save must not leave them out.
 */
export function findRestoredValues(
  look: { fixtureValues: LookValue[] },
  deletedIds: ReadonlySet<string>,
  currentIds: Set<string> | null,
  submittedIds: ReadonlySet<string>
): { fixtureId: string; channels: { offset: number; value: number }[] }[] {
  return look.fixtureValues
    .filter(
      ({ fixture: { id } }) => deletedIds.has(id) && currentIds?.has(id) && !submittedIds.has(id)
    )
    .map(({ fixture, channels }) => ({
      fixtureId: fixture.id,
      channels: (channels ?? []).map(({ offset, value }) => ({ offset, value })),
    }));
}

/**
 * Fixtures of the look whose values to send differ from the loaded ones, so the
 * user has unsaved edits for them.
 */
export function findEditedFixtureIds(
  submitted: readonly {
    fixtureId: string;
    channels: readonly { offset: number; value: number }[];
  }[],
  lookValues: readonly LookValue[]
): Set<string> {
  const loaded = new Map(lookValues.map((value) => [value.fixture.id, value.channels ?? []]));
  return new Set(
    submitted
      .filter(({ fixtureId, channels }) => {
        const loadedChannels = loaded.get(fixtureId);
        if (!loadedChannels) return false;
        const loadedByOffset = new Map(loadedChannels.map(({ offset, value }) => [offset, value]));
        return (
          channels.length !== loadedByOffset.size ||
          channels.some(({ offset, value }) => loadedByOffset.get(offset) !== value)
        );
      })
      .map(({ fixtureId }) => fixtureId)
  );
}

/**
 * Submitted fixtures whose edits a recovery keeps and that the refetched look
 * may lack: edited ones, and ones that were not in the loaded look.
 */
export function findKeptFixtureIds(
  submitted: readonly { fixtureId: string }[],
  lookValues: readonly LookValue[],
  editedIds: ReadonlySet<string>,
  deletedIds: readonly string[]
): string[] {
  const lookIds = new Set(lookValues.map((value) => value.fixture.id));
  return submitted
    .map(({ fixtureId }) => fixtureId)
    .filter((id) => !deletedIds.includes(id) && (editedIds.has(id) || !lookIds.has(id)));
}

/**
 * Which submitted fixtures no longer exist. Without an ID list, a fixture counts
 * as missing only if it was in the old look and is gone from the refetched one,
 * so a pending add is never mistaken for a deleted fixture. It may also just have
 * been taken out of the look, so fixtures in `editedIds` are then kept.
 */
export function findMissingFixtureIds({
  submittedIds,
  currentIds,
  previousLookIds,
  refetchedLookIds,
  editedIds = new Set(),
}: {
  submittedIds: readonly string[];
  currentIds: Set<string> | null;
  previousLookIds: Set<string>;
  refetchedLookIds: Set<string>;
  editedIds?: ReadonlySet<string>;
}): string[] {
  if (currentIds !== null) {
    return submittedIds.filter((id) => !currentIds.has(id));
  }
  return submittedIds.filter(
    (id) => previousLookIds.has(id) && !refetchedLookIds.has(id) && !editedIds.has(id)
  );
}

/**
 * After a rejected save: refetch the look and the fixture IDs, and return the
 * submitted fixtures that no longer exist. Never rejects; an empty array means
 * "nothing explained by deletion".
 *
 * Uses `client.query`, not a hook's `refetch()`. A hook's refetch changes its
 * network status, which re-runs `onCompleted` and would wipe unsaved edits.
 */
export async function findFixturesDeletedElsewhere(
  client: ApolloClient<object>,
  {
    lookId,
    projectId,
    submittedIds,
    previousLookIds,
    editedIds,
  }: {
    lookId: string;
    projectId: string | null | undefined;
    submittedIds: readonly string[];
    previousLookIds: Set<string>;
    /** Fixtures with unsaved edits; removed only if the ID list proves they are gone */
    editedIds?: ReadonlySet<string>;
  }
): Promise<string[]> {
  try {
    const [{ data }, currentIds] = await Promise.all([
      client.query<{
        look: { id: string; fixtureValues: { fixture: { id: string } }[] } | null;
      }>({
        query: GET_LOOK,
        variables: { id: lookId },
        fetchPolicy: 'network-only',
      }),
      fetchProjectFixtureIds(client, projectId),
    ]);
    if (!data?.look) return [];
    return findMissingFixtureIds({
      submittedIds,
      currentIds,
      previousLookIds,
      refetchedLookIds: new Set(data.look.fixtureValues.map((value) => value.fixture.id)),
      editedIds,
    });
  } catch {
    // Without a fresh look, nothing may be removed from the user's edits.
    return [];
  }
}
