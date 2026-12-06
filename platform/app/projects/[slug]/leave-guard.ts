// A page-wide "are you sure you want to leave?" for navigations that do not
// unload the page (router.push, sign-out). The workspace sets it while a
// once-only device key or connection code is on screen (device-panel.tsx).
let leaveMessage: string | null = null;

export function setLeaveGuard(message: string | null) {
  leaveMessage = message;
}

/** True when leaving is fine: no guard set, or the user confirmed. */
export function confirmLeave(): boolean {
  return !leaveMessage || window.confirm(leaveMessage);
}
