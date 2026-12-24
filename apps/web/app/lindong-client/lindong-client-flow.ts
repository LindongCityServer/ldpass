export type LindongSessionState = 'loading' | 'ready' | 'signed-out' | 'error';

export function createReturnPath(pathname: string, search: string): string {
  return `${pathname}${search}`;
}

export function createLoginHref(returnPath: string): string {
  return `/login?next=${encodeURIComponent(returnPath)}`;
}

export function canApprove(
  busy: boolean,
  sessionState: LindongSessionState,
  user: { status: string } | null,
): boolean {
  return !busy && sessionState === 'ready' && user?.status === 'Active';
}
