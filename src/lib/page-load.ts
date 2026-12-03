/**
 * Full page loads. They are in a module of their own because tests cannot
 * replace `window.location`.
 */

/** Loads the current page again. */
export function reloadPage(): void {
  window.location.reload();
}

/** Loads another page. The back button does not lead to this one. */
export function openPage(url: string): void {
  window.location.replace(url);
}
