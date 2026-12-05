import { test, expect, Route } from '@playwright/test';

/**
 * E2E: the Import / Export page offers the ETC Eos ASCII (.asc) format for
 * both import and export.
 *
 * This stubs the GraphQL endpoint so the test does not depend on a real
 * lacylights-go backend. It intercepts POSTs to /graphql, dispatches on
 * the operation name and answers every operation the page sends when it
 * loads. Any operation the stub does not know is recorded, and the test
 * fails if there is one (checked in afterEach, so the list is reported even
 * when a visible check fails first). Only operations sent while the page
 * loads are covered; one sent much later, for example by a timer, is not.
 *
 * Subscriptions use a WebSocket, not HTTP POSTs. The WebSocket route below
 * closes every WebSocket the page opens (the GraphQL one, /ws in the static
 * build or ws://localhost:4000/graphql in dev mode, and the Stream Dock one
 * on 127.0.0.1:4100/4101). So the page never reaches a real backend or
 * device on this machine. Subscriptions are not checked.
 *
 * The full happy-path import and export — which
 * would create real database state — are covered by the Jest tests in
 * src/components/import-export/__tests__/ProjectImportPanel.test.tsx and
 * src/components/import-export/__tests__/ProjectExportPanel.test.tsx.
 */

type GqlBody = { operationName?: string; query?: string; variables?: Record<string, unknown> };

// Use fixed timestamps so the GraphQL stub responses are deterministic across
// test runs; otherwise re-running the suite produces different mocked payloads.
const PROJECT = {
  id: 'p-eos-e2e',
  name: 'Eos E2E Project',
  description: '',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  layoutCanvasWidth: 2000,
  layoutCanvasHeight: 2000,
  groupId: 'g1',
  group: { id: 'g1', name: 'Personal', isPersonal: true },
};

function inferOperation(body: GqlBody): string {
  if (body.operationName) return body.operationName;
  const m = body.query?.match(/(?:query|mutation|subscription)\s+(\w+)/);
  return m ? m[1] : '';
}

function makeGraphQLHandler(unhandledOps: string[]): (route: Route) => Promise<void> {
  return async (route: Route): Promise<void> => {
    const request = route.request();
    let body: GqlBody = {};
    try {
      body = JSON.parse(request.postData() ?? '{}') as GqlBody;
    } catch {
      body = {};
    }
    const op = inferOperation(body);

    const respond = (data: unknown) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ data }),
      });

    switch (op) {
      case 'GetAuthEnabled':
        return respond({ authEnabled: false });
      case 'GetProjects':
        return respond({ projects: [PROJECT] });
      case 'GetProject':
        return respond({ project: { ...PROJECT, fixtures: [], looks: [], cueLists: [] } });
      case 'GetMyInvitations':
        return respond({ myInvitations: [] });
      case 'CheckDeviceAuthorization':
        return respond({
          checkDeviceAuthorization: {
            isAuthorized: true,
            isPending: false,
            device: null,
            defaultUser: null,
          },
        });
      case 'GetSystemInfo':
        return respond({
          systemInfo: { artnetBroadcastAddress: '127.0.0.1', artnetEnabled: false, fadeUpdateRateHz: 60 },
        });
      case 'GetUndoRedoStatus':
        return respond({
          undoRedoStatus: {
            projectId: PROJECT.id,
            canUndo: false,
            canRedo: false,
            currentSequence: 0,
            totalOperations: 0,
            undoDescription: null,
            redoDescription: null,
          },
        });
      case 'GetGlobalPlaybackStatus':
        return respond({
          globalPlaybackStatus: {
            isPlaying: false,
            isPaused: false,
            isFading: false,
            cueListId: null,
            cueListName: null,
            currentCueIndex: null,
            cueCount: null,
            currentCueName: null,
            fadeProgress: null,
            lastUpdated: '2026-01-01T00:00:00.000Z',
          },
        });
      case 'GetDataExportTables':
        return respond({
          dataExportTables: [
            { table: 'FIXTURES', label: 'Fixtures', scope: 'project', scopeRequired: false, columns: ['Name'] },
          ],
        });
      default:
        unhandledOps.push(op || 'unknown');
        // Fail fast on unhandled GraphQL operations so this test signals when
        // the app starts issuing new queries the stub hasn't accounted for,
        // rather than silently passing on `{ data: null }`.
        return route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({
            errors: [
              {
                message: `Unhandled GraphQL operation in e2e stub: ${op || 'unknown'}`,
              },
            ],
          }),
        });
    }
  };
}

// Filled by the GraphQL stub; reset before each test and checked after it.
let unhandledOps: string[] = [];

test.beforeEach(async ({ page }) => {
  unhandledOps = [];
  await page.route('**/graphql', makeGraphQLHandler(unhandledOps));
  // Close every WebSocket at once, so no real backend or device is reached.
  await page.routeWebSocket(() => true, (ws) => ws.close());
});

test.afterEach(() => {
  // Runs even when the test failed, so a missing stub case is always named.
  expect(unhandledOps, 'GraphQL operations the e2e stub did not answer').toEqual([]);
});

test('offers ETC Eos ASCII (.asc) for import and export on the Import / Export page', async ({ page }) => {
  await page.goto('/import-export/');
  await expect(page.getByRole('heading', { level: 1, name: 'Import / Export' })).toBeVisible({ timeout: 15_000 });

  // Import: Eos is an option in the Format select, and picking it limits the file picker to .asc.
  const importSection = page.locator('#import-export-section-import');
  const formatSelect = importSection.getByRole('combobox', { name: 'Format' });
  await expect(formatSelect.locator('option[value="eos"]')).toHaveText('ETC Eos ASCII (.asc)');
  await formatSelect.selectOption('eos');
  await expect(formatSelect).toHaveValue('eos');
  await expect(importSection.getByLabel('Project file')).toHaveAttribute('accept', '.asc');

  // Export: the Eos card's button is shown and enabled for the stubbed project.
  const exportSection = page.locator('#import-export-section-export');
  const eosExport = exportSection.getByRole('button', { name: 'Export as ETC Eos ASCII (.asc)' });
  await expect(eosExport).toBeVisible();
  await expect(eosExport).toBeEnabled();

  // Let the requests sent while the page loaded finish, so afterEach sees them all.
  await page.waitForLoadState('networkidle');
});
