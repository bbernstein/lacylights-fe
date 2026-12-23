/**
 * Utility functions for keyboard event handling
 */

/** Roles of overlays that own every key pressed inside them. */
const OVERLAY_ROLES: ReadonlyArray<string | null | undefined> = ["menu", "dialog"];

/**
 * Determines if page-level keyboard shortcuts should ignore a keyboard event, because
 * the key press belongs to something else:
 * - the user is typing in an input field;
 * - focus is inside an open menu or dialog, where Enter activates the focused item and
 *   Escape closes the overlay;
 * - another handler already acted on it and called preventDefault(). Menus and dialogs do
 *   this when Escape closes them, which also covers overlays that don't hold the focus.
 *
 * The function checks the event target and walks up the DOM tree to handle cases where
 * the event originates from a nested element within such a container.
 *
 * @param event - The keyboard event to check
 * @returns true if shortcuts should ignore the event, false if they should process it
 */
export function shouldIgnoreKeyboardEvent(event: KeyboardEvent): boolean {
  if (event.defaultPrevented) {
    return true;
  }

  // Defensive check: ensure event has a target
  if (!event.target) {
    return false;
  }

  const target = event.target as HTMLElement;

  // Walk up the DOM tree to check if the target or any parent is an editable element
  let element: HTMLElement | null = target;
  while (element) {
    // Get tagName in uppercase for case-insensitive comparison (defensive programming)
    // Fallback to empty string for non-standard DOM nodes that may lack tagName
    const tagName = element.tagName?.toUpperCase() || '';

    // Ignore events from input fields, textareas, select elements, content-editable
    // elements, and anything inside a menu or dialog
    if (
      tagName === "INPUT" ||
      tagName === "TEXTAREA" ||
      tagName === "SELECT" ||
      element.contentEditable === "true" ||
      OVERLAY_ROLES.includes(element.getAttribute?.("role"))
    ) {
      return true;
    }
    element = element.parentElement;
  }

  return false;
}
