# CLAUDE.md

This file provides guidance to Claude Code when working with code in this repository.

## Project Overview

LacyLights Frontend is the web-based user interface for the LacyLights theatrical lighting control system. Built with Next.js and React, it provides a modern lighting console experience with real-time updates via GraphQL subscriptions.

**Role in LacyLights Ecosystem:**
- Primary user interface for lighting designers and operators
- Consumes GraphQL API from lacylights-go backend
- Real-time look visualization and control
- Touch-optimized for mobile devices and tablets

## Development Commands

### Development Server
```bash
npm run dev              # Start Next.js dev server (http://localhost:3000)
npm run build            # Production build
npm run start            # Start production server
npm run build:static     # Build for static export (RPi deployment)
npm run serve:static     # Serve static build locally
```

### Code Generation
```bash
npm run codegen          # Generate TypeScript types from GraphQL schema
npm run codegen:watch    # Watch mode for GraphQL codegen
```

### Testing
```bash
npm test                 # Run Jest unit tests
npm run test:watch       # Watch mode for tests
npm run test:coverage    # Generate coverage report
npm run test:ci          # CI mode with coverage
npm run test:e2e         # Run Playwright E2E tests
npm run test:e2e:ui      # Run E2E tests with UI
```

### Code Quality
```bash
npm run lint             # Run ESLint
npm run lint:fix         # Fix auto-fixable lint issues
npm run lint:ci          # CI mode (warnings as errors)
npm run type-check       # TypeScript type checking
npm run check            # Run both type-check and lint
```

## Architecture

### Directory Structure

```
lacylights-fe/
├── src/
│   ├── app/             # Next.js App Router pages
│   ├── components/      # React components (flat structure)
│   │   └── __tests__/   # Component tests
│   ├── contexts/        # React Context providers
│   ├── hooks/           # Custom React hooks
│   ├── graphql/         # GraphQL queries and mutations
│   ├── generated/       # Auto-generated GraphQL types
│   ├── types/           # TypeScript type definitions
│   ├── utils/           # Utility functions
│   ├── lib/             # Library integrations (Apollo, etc.)
│   ├── constants/       # App-wide constants
│   └── data/            # Static data (fixture definitions)
├── public/              # Static assets
└── e2e/                 # Playwright E2E tests
```

### Key Technologies

- **Next.js 15**: React framework with App Router
- **React 18**: UI library with concurrent features
- **Apollo Client**: GraphQL client with caching
- **Tailwind CSS**: Utility-first styling
- **TypeScript**: Type-safe development
- **graphql-codegen**: Type generation from schema
- **Jest + Testing Library**: Unit testing
- **Playwright**: E2E testing

## Important Patterns

### GraphQL Integration
All backend communication uses Apollo Client with generated TypeScript types:

```typescript
// Queries are in src/graphql/
import { useQuery } from '@apollo/client';
import { GET_PROJECT } from '@/graphql/projects';

const { data, loading } = useQuery(GET_PROJECT, {
  variables: { id: projectId }
});
```

**After lacylights-go schema changes:**
1. Ensure backend is running
2. Run `npm run codegen` to regenerate types
3. Update queries/mutations in `src/graphql/`

### Component Structure
- Components use a flat directory structure
- Each component should have a corresponding test file
- Use custom hooks for shared logic
- Prefer composition over inheritance

### State Management
- **Apollo Cache**: Server state (projects, fixtures, looks)
- **React Context**: UI state (selected project, theme)
- **Local State**: Component-specific state

### Real-time Updates
WebSocket subscriptions provide live updates:
- Look activation changes
- Cue playback status
- DMX output monitoring

## Testing Guidelines

### Unit Tests
- Place tests in `__tests__/` directories alongside source files (e.g., `src/components/__tests__/`)
- Use React Testing Library
- Mock Apollo Client responses
- Test user interactions, not implementation

```typescript
// Example test pattern
import { render, screen } from '@testing-library/react';
import { MockedProvider } from '@apollo/client/testing';

const mocks = [{ request: {...}, result: {...} }];

render(
  <MockedProvider mocks={mocks}>
    <Component />
  </MockedProvider>
);
```

### E2E Tests
- Use Playwright in `e2e/` directory
- Test complete user workflows
- Run against static build for consistency
- The specs need no backend. `dynamic-routes.spec.ts` only checks URLs and
  page text. `eos-import-export.spec.ts` answers GraphQL with a `page.route`
  stub, and fails if the page sends an operation the stub does not answer
  while it loads (add a case to the stub when a page starts sending a new
  one). It closes every WebSocket the page opens, so it never reaches a
  local backend or Stream Dock; subscriptions are not checked.
- Run them with `npm run test:e2e:static` (builds the static export, then
  runs Playwright in Chromium). It always starts its own static server, so
  the port must be free (stop `npm run dev` or pick another `E2E_PORT`).
- Set `E2E_PORT` to use a port other than 3000, e.g.
  `E2E_PORT=3230 npm run test:e2e:static`. Playwright passes it to the web
  server as `PORT`.
- CI runs them in the `e2e` job of `ci.yml` (ubuntu-24.04, because
  `playwright install --with-deps` does not support ubuntu-latest yet) and
  uploads the Playwright report and traces as the `playwright-report`
  artifact. The job is not a required check yet.
- Specs that need a real backend belong in lacylights-test, not here.

### Coverage Requirements
- Lines: 62%
- Functions: 56%
- Branches: 52%
- Statements: 61%

## CI/CD

| Workflow | File | Purpose |
|----------|------|---------|
| CI | `ci.yml` | Tests, lint, type-check, build on PRs |
| Contract Tests | `contract-tests.yml` | Validate frontend queries against backend |
| Release | `release.yml` | Build and deploy releases |

## Configuration

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `NEXT_PUBLIC_GRAPHQL_URL` | `http://localhost:4000/graphql` | Backend GraphQL URL |
| `NEXT_PUBLIC_GRAPHQL_WS_URL` | `ws://localhost:4000/graphql` | WebSocket URL |
| `STATIC_EXPORT` | `false` | Enable static export mode |

### Services and Ports

| Service | Port | Description |
|---------|------|-------------|
| Next.js Dev | 3000 | Development server |
| Next.js Prod | 3000 | Production server |
| Static Server | 3000 | Static export server |

## Related Repositories

| Repository | Relationship |
|------------|--------------|
| [lacylights-go](https://github.com/bbernstein/lacylights-go) | Backend API this frontend consumes |
| [lacylights-mcp](https://github.com/bbernstein/lacylights-mcp) | MCP server for AI features |
| [lacylights-test](https://github.com/bbernstein/lacylights-test) | Integration tests for frontend+backend |
| [lacylights-terraform](https://github.com/bbernstein/lacylights-terraform) | Distribution infrastructure - releases uploaded here |
| [lacylights-rpi](https://github.com/bbernstein/lacylights-rpi) | Production platform - hosts this frontend on Raspberry Pi |
| [lacylights-mac](https://github.com/bbernstein/lacylights-mac) | Production platform - hosts this frontend on macOS |

## Important Notes

- Always run `npm run check` before committing
- GraphQL schema changes in backend require `npm run codegen`
- Static export mode disables API routes
- Use `npm run build:static` for RPi deployment
- Mobile-first design - test on touch devices

## Key Components

### Layout Canvas
- Pixel-based canvas (2000x2000px default)
- Touch gesture support for mobile
- Drag-and-drop fixture positioning

### Channel Sliders
- Real-time DMX channel control
- Fade behavior indicators
- Color picker integration

### Cue List
- Timeline-based cue management
- Fade time editing
- Playback controls

### Login renewal
Keeps signed-in sessions active. `renewLogin()` in `src/lib/auth-renewal.ts`
gets new tokens. Calls made at the same time share one request.

- It is called in three ways:
  1. Early: the timer (`startRenewalTimer`, through `useLoginRenewal`) renews at
     two thirds of the token lifetime. Page load in `AuthContext` uses the same
     function.
  2. On demand: `authRenewalLink` (`src/lib/auth-renewal-link.ts`) renews when a
     request gets "not authenticated", then sends that request once more. It
     must stay before `authLink`, so the second request has the new token.
  3. Before a WebSocket connects: `connectionParams` in
     `src/lib/apollo-client.ts`. It must never reject, because graphql-ws would
     then stop reconnecting.
- Retry rule: a query is sent again if any part was refused (queries change
  nothing). A mutation is sent again only if EVERY root field has its own
  "not authenticated" error (path length 1) and there is no other error. If any
  root field returned a result, it is not sent again. Only one retry, and never
  for `login`, `register`, `refreshToken`, subscriptions or network errors.
- Trouble with the network or the server keeps the login and tries again later.
  A renewal clears it only for the server answers listed in `ENDED_MESSAGES`.
- Main app: when the person changes, the whole page is loaded again
  (`leavePage` in `AuthContext`). With no login stored, it opens the login page,
  which leads back. Never swap people inside an open page: `ProjectProvider`
  creates a project when it sees a list without the active group's projects.
- Sign-in and registration on a page (`login()`, `register()` in `AuthContext`)
  first clear the device state and show nobody, then load the user, then empty
  and reload the cache (`reloadData`, errors ignored), and only then show the
  new user. If the user cannot be loaded, nobody is shown and the stored login
  stays; the next page shows the waiting message until the server answers,
  then loads again. Sign-out always checks for an approved device, even when
  the reload fails.
- `loadUser()` is the only caller of `fetchMe()`. An answer with an error is no
  user: Apollo can still hand back an earlier answer's `data` with the error.
- A normal renewal never loads a page. The login page never reloads. Standalone
  pages (`StandaloneLoginRenewal`) never reload: they load their data again, or
  open the login page when the login ended and no device is approved. A reload
  needs a new event or a fresh server answer, or it could repeat forever.
- Whose login is stored: read it from the access token (`getTokenOwner`).
- A page that cannot show the user of a stored login stays hidden until the
  server answers, so that the reload loses no edits.
- Other tabs notice through the browser's `storage` event (`useLoginRenewal`). A
  removed login counts as ended.
- The due time uses the token's own lifetime (`exp - iat`). Never compare `exp`
  with the browser clock: a device clock can be wrong.
- A new layout without `AuthProvider` must mount `StandaloneLoginRenewal`, as
  `src/app/(standalone)/layout.tsx` does.

### Import/Export
- Page: `/import-export` (`src/app/(main)/import-export/page.tsx` wraps
  `src/components/import-export/ImportExportPage.tsx` in a Suspense boundary
  for `useSearchParams`). Query params: `section` (`import` | `fixtures` |
  `export` | `data`), `project`, and `table` / `scopeId` (data export preselection).
- Panels: `ProjectImportPanel` (auto-detect + explicit format override,
  results, "Switch to imported project"), `ProjectExportPanel`
  (project picker, LacyLights JSON / ETC Eos ASCII; QLC+ is hidden until
  go#91/go#97 via `available: false` in `src/lib/importExport/formats.ts`) and
  `DataExportPanel` (CSV / Excel export of a data list, table picker from
  `dataExportTables`, look / cue list / look board picker, workbook export).
- `GdtfImportPanel` ("Fixture definitions (GDTF)"): Choose files
  (`.gdtf,.zip`), Choose folder (`webkitdirectory`, set via ref) and drag and
  drop (dropped folders expanded with `webkitGetAsEntry`; unreadable entries
  become read errors). One operation at a time (lock taken before the first
  await). Files are unzipped
  in the browser with `fflate` (`src/lib/importExport/gdtf.ts`,
  `collectGdtfDescriptions`; limits mirror lacylights-go
  `internal/services/gdtf/archive.go`: 2000 entries per archive,
  description.xml <= 32 MB, nested depth <= 2, `__MACOSX/` and `._*`
  skipped, names like `outer.zip/dir/Foo.gdtf`) and only description.xml is
  sent to `IMPORT_GDTF_FIXTURES` in sequential batches of at most 25 files
  and 64 MB of UTF-8 XML (`GDTF_BATCH_MAX_BYTES`) (`runGdtfImport` in `gdtfImport.ts`, which evicts
  `ROOT_QUERY.fixtureDefinitions` afterwards so pickers reload). Results
  table + CSV (`csv.ts`). Backends without the mutation show "update
  LacyLights" (`GDTF_IMPORT_FEATURE`, `useGdtfImportUnsupported`).
- Data export (CSV / XLSX) is generated by the backend and returned as
  base64 (`src/graphql/dataExport.ts`). Run every export Query through
  `src/lib/importExport/dataExport.ts` (`runExportQuery` forces
  `fetchPolicy: 'no-cache'` so payloads stay out of the Apollo cache).
  Table rules come from the server: load the table list with
  `useDataExportTables` (`fetchDataExportTables`), whose entries carry
  `scope` (`none` means no project needed; see `tableNeedsProject`) and
  `scopeRequired` (whether a look / cue list / look board must be chosen).
  Backends without `DataExportTableInfo.scopeRequired` (lacylights-go
  v0.4.1) are retried with `GET_DATA_EXPORT_TABLES_LEGACY` and get the
  legacy frontend rules (`isScopeRequired`, `SCOPE_OPTIONAL_TABLES`,
  `isProjectOptional`), which are fallbacks only. The panel's pickers use
  the names-only `GET_DATA_EXPORT_*_NAMES` queries.
- `src/components/ExportMenuButton.tsx`: "Export ▾" (CSV / Excel / "More
  import/export options…") on /fixtures, /looks, look editor, /effects,
  look board, /cue-lists, cue list page and Settings → OFL. Add it to any
  new list page once the backend registers a table for it.
- Pure logic lives in `src/lib/importExport/` (format detection, filenames,
  GraphQL helpers, `downloadFile` / `downloadBase64` with Mac bridge
  `window.lacylights.download` / `downloadBinary` and Blob fallback).
- Entry points: Project menu → "Import / Export…", Manage Projects toolbar
  button, per-row Save (LacyLights JSON) + ⋯ → "More export options…",
  Settings → OFL "More import/export options…".
- Eos warnings rendered via `EosWarningsList` (`src/components/EosWarningsList.tsx`),
  grouped by warning code. Imports are Mutations (`IMPORT_PROJECT_FROM_EOS`,
  …); project exports are Queries (`PROJECT_EXPORT`, `PROJECT_EXPORT_QLC`,
  `PROJECT_EXPORT_EOS` in `src/graphql/projects.ts`; the old export
  Mutations are deprecated in the backend).
- Older backends (Mac / Pi update frontend and backend separately):
  `src/lib/importExport/backendCompat.ts`. Project exports call the
  Query first and, on `Cannot query field "projectExport…" on type "Query"`,
  retry with the legacy Mutation (`LEGACY_EXPORT_PROJECT*`); other errors
  propagate. When `dataExportTables` / `exportDataTable` /
  `exportDataWorkbook` is unknown, `DataExportPanel` and `ExportMenuButton`
  show "update LacyLights" instead of CSV / Excel. Both outcomes are
  remembered per Apollo client (`useDataExportUnsupported`).
- Downloaded export filenames use the frontend format table's extension
  (e.g. `.asc`) rather than the backend's `filenameSuffix` field
