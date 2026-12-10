export const STATUS_LABELS: Record<string, { label: string; tone: 'muted' | 'info' | 'success' | 'danger' }> = {
  chatting: { label: '대화 중', tone: 'muted' },
  planned: { label: '설계서 확인 중', tone: 'info' },
  generating: { label: '생성 중...', tone: 'info' },
  ready: { label: '✅ 완성', tone: 'success' },
  failed: { label: '❌ 생성 실패', tone: 'danger' },
  building_apk: { label: 'APK 빌드 중', tone: 'info' },
  ready_with_apk: { label: '✅ APK 준비됨', tone: 'success' },
  apk_failed: { label: '❌ APK 실패', tone: 'danger' },
};

export function statusInfo(status: string) {
  return STATUS_LABELS[status] ?? { label: status, tone: 'muted' as const };
}

export const TONE_STYLE: Record<string, { bg: string; color: string }> = {
  muted: { bg: 'var(--surface-muted)', color: 'var(--text-muted)' },
  info: { bg: 'var(--accent-blue-bg)', color: 'var(--primary)' },
  success: { bg: 'var(--accent-green-bg)', color: 'var(--accent-green)' },
  danger: { bg: 'var(--accent-red-bg)', color: 'var(--accent-red)' },
};
