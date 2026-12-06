import 'server-only';

// The "deleting" marker for account deletion - why it exists and why it is
// in memory: lib/account-deletion.ts. Its own module because project
// creation (lib/project-store.ts) checks it and account deletion imports
// project-store.

const deleting = new Set<string>();

export const ACCOUNT_DELETING_MESSAGE = '계정을 삭제하는 중이라 새 작업을 시작할 수 없어요.';

export function isAccountDeleting(userId: string): boolean {
  return deleting.has(userId);
}

/** Mark the account as being deleted. False if it already was (a second request). */
export function markAccountDeleting(userId: string): boolean {
  if (deleting.has(userId)) return false;
  deleting.add(userId);
  return true;
}

export function unmarkAccountDeleting(userId: string): void {
  deleting.delete(userId);
}
