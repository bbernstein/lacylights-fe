import type { ApolloClient } from '@apollo/client';
import { GET_PROJECT_FIXTURE_IDS } from '@/graphql/fixtures';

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
