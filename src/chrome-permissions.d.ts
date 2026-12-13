// @types/chrome 0.0.270 omits the standard Event.removeListener method
// from PermissionsRemovedEvent. Chromium implements it: see
// https://developer.chrome.com/docs/extensions/reference/api/events
// and https://github.com/DefinitelyTyped/DefinitelyTyped/discussions/67243.
declare namespace chrome.permissions {
  interface PermissionsRemovedEvent {
    removeListener(callback: (permissions: Permissions) => void): void;
  }
}
