import { canManageFixtureLibrary, FIXTURE_LIBRARY_ADMIN_NOTE } from '../fixtureLibraryAccess';

describe('canManageFixtureLibrary', () => {
  it.each([
    // [isAuthEnabled, isAdmin, isDeviceAuth, expected]
    [false, false, false, true],
    [false, true, false, true],
    [true, true, false, true],
    [true, false, false, false],
    [true, false, true, true],
    [true, true, true, true],
  ])(
    'isAuthEnabled=%s isAdmin=%s isDeviceAuth=%s -> %s',
    (isAuthEnabled, isAdmin, isDeviceAuth, expected) => {
      expect(canManageFixtureLibrary({ isAuthEnabled, isAdmin, isDeviceAuth })).toBe(expected);
    },
  );
});

describe('FIXTURE_LIBRARY_ADMIN_NOTE', () => {
  it('has the exact admin-only copy', () => {
    expect(FIXTURE_LIBRARY_ADMIN_NOTE).toBe(
      'Only administrators can import or update the Open Fixture Library.',
    );
  });
});
