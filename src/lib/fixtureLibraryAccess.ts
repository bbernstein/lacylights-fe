/**
 * Who may start or cancel an Open Fixture Library import from the UI.
 *
 * The lacylights-go 2d auth split policy makes `triggerOFLImport` and
 * `cancelOFLImport` admin-only when auth is enabled. The frontend mirrors
 * that as a UI gate only; the server remains the enforcement point.
 */
export interface FixtureLibraryAccessInput {
  isAuthEnabled: boolean;
  isAdmin: boolean;
  isDeviceAuth: boolean;
}

/** Note shown when the import/cancel controls are disabled for the current user. */
export const FIXTURE_LIBRARY_ADMIN_NOTE =
  'Only administrators can import or update the Open Fixture Library.';

/**
 * Returns true when the fixture library import/cancel controls should be
 * enabled.
 *
 * - Auth disabled: always allowed (unchanged behavior).
 * - JWT session: allowed only for admins (the fe role matches the server's).
 * - Device-only auth: NOT gated. The server derives a device's role from
 *   `device.permissions` (lacylights-go `mapDevicePermissionsToRole`), but
 *   `DEVICE_FRAGMENT` does not load `permissions`, so the fe's `isAdmin`
 *   reflects the device's defaultUser instead and cannot predict the server's
 *   decision. A rejection there is shown by the OFLManagement error alert.
 */
export function canManageFixtureLibrary(auth: FixtureLibraryAccessInput): boolean {
  return !auth.isAuthEnabled || auth.isDeviceAuth || auth.isAdmin;
}
