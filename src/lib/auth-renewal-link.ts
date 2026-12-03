/**
 * Keeps signed-in sessions active: when the server answers "not authenticated",
 * this link renews the login and sends the request once more.
 *
 * It must come before the link that sets the authorization header, so that the
 * second request carries the new token.
 */

import { ApolloLink, FetchResult, Observable, Operation } from '@apollo/client';
import {
  createFragmentMap,
  getFragmentDefinitions,
  getMainDefinition,
} from '@apollo/client/utilities';
import type { DocumentNode, FieldNode, SelectionSetNode } from 'graphql';
import { isRenewalDue, renewLogin } from '@/lib/auth-renewal';
import { getAccessToken } from '@/lib/auth-storage';

const NOT_AUTHENTICATED = 'not authenticated';

/** Root fields that sign in or renew. A renewal cannot help them. */
const SIGN_IN_FIELDS = new Set(['login', 'register', 'refreshToken']);

type ResponseError = { message: string; path?: readonly (string | number)[] };

/** A token that the server still refused right after a renewal. */
let unhelpfulToken: string | null = null;

/** Lists the root fields, including those inside fragments. */
function getRootFields(query: DocumentNode): FieldNode[] {
  const fragments = createFragmentMap(getFragmentDefinitions(query));

  const collect = (selectionSet: SelectionSetNode): FieldNode[] =>
    selectionSet.selections.flatMap((selection) => {
      if (selection.kind === 'Field') return [selection];
      if (selection.kind === 'InlineFragment') return collect(selection.selectionSet);
      const fragment = fragments[selection.name.value];
      return fragment ? collect(fragment.selectionSet) : [];
    });

  return collect(getMainDefinition(query).selectionSet);
}

function getOperationType(query: DocumentNode): string | undefined {
  const definition = getMainDefinition(query);
  return definition.kind === 'OperationDefinition' ? definition.operation : undefined;
}

const isRefusal = (error: ResponseError) => error.message === NOT_AUTHENTICATED;

/**
 * Whether a request with these errors can be sent again without doing anything
 * twice.
 *
 * - Query: yes if anything was refused. Queries change nothing.
 * - Mutation: only if every root field has its own refusal and there is no
 *   other error. Then no field ran. `data: null` is not proof of that: the
 *   server runs the other root fields even after one fails.
 *
 * `@skip` and `@include` are ignored: a skipped field has no error, so the
 * request is not sent again, which is safe.
 */
export function isSafeToRetry(query: DocumentNode, errors: readonly ResponseError[]): boolean {
  const type = getOperationType(query);
  if (type === 'query') return errors.some(isRefusal);
  if (type !== 'mutation') return false;

  if (!errors.every((error) => isRefusal(error) && error.path?.length === 1)) return false;

  const refusedKeys = new Set(errors.map((error) => error.path?.[0]));
  const rootKeys = new Set(
    getRootFields(query).map((field) => field.alias?.value ?? field.name.value)
  );
  return refusedKeys.size === rootKeys.size && [...rootKeys].every((key) => refusedKeys.has(key));
}

/** Whether this kind of request may trigger a renewal at all. */
function mayRenewFor(query: DocumentNode): boolean {
  return (
    getOperationType(query) !== 'subscription' &&
    !getRootFields(query).some((field) => SIGN_IN_FIELDS.has(field.name.value))
  );
}

/** The token this request was sent with, or null. */
function getSentToken(operation: Operation): string | null {
  const header: string | undefined = operation.getContext().headers?.authorization;
  return header?.replace(/^Bearer /, '') || null;
}

/** Renews the login if needed. Resolves to true if sending again may work. */
async function prepareRetry(operation: Operation): Promise<boolean> {
  const sentToken = getSentToken(operation);
  const currentToken = getAccessToken();

  // The login was renewed while this request was running.
  if (currentToken && currentToken !== sentToken) return true;

  // A renewal did not help this token, for example because a device login was
  // refused something only users may do. Renew again only once it is due: then
  // the token may simply have expired.
  if (unhelpfulToken !== null && sentToken === unhelpfulToken && !isRenewalDue()) return false;

  return (await renewLogin()) === 'renewed';
}

/**
 * Renews the login after a "not authenticated" answer and sends the request
 * once more, if `isSafeToRetry()` allows it.
 */
export const authRenewalLink = new ApolloLink((operation, forward) => {
  if (!mayRenewFor(operation.query)) return forward(operation);

  return new Observable<FetchResult>((observer) => {
    let closed = false;
    /** The refused result, kept while a renewal is pending. */
    let refused: FetchResult | null = null;
    let retry: { unsubscribe(): void } | undefined;

    const retryOrPassOn = async (result: FetchResult) => {
      const ready = await prepareRetry(operation);
      if (closed) return;

      if (!ready) {
        observer.next(result);
        observer.complete();
        return;
      }

      // This result is passed on whatever it says, so there is only one retry.
      retry = forward(operation).subscribe({
        next: (retryResult) => {
          if (retryResult.errors?.some(isRefusal)) unhelpfulToken = getSentToken(operation);
          observer.next(retryResult);
        },
        error: (error) => observer.error(error),
        complete: () => observer.complete(),
      });
    };

    const first = forward(operation).subscribe({
      next: (result) => {
        if (!isSafeToRetry(operation.query, result.errors ?? [])) {
          observer.next(result);
          return;
        }
        refused = result;
        void retryOrPassOn(result);
      },
      error: (error) => {
        // A failed HTTP response can deliver its body first. Never retry those.
        if (refused) observer.next(refused);
        observer.error(error);
      },
      complete: () => {
        if (!refused) observer.complete();
      },
    });

    // Runs on unsubscribe, and also after `complete` or `error`.
    return () => {
      closed = true;
      first.unsubscribe();
      retry?.unsubscribe();
    };
  });
});

/** Forgets the unhelpful token. For tests only. */
export function resetAuthRenewalLink(): void {
  unhelpfulToken = null;
}
