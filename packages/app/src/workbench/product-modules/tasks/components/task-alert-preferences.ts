function preferenceKey(projectId: string, userId: string): string {
  return `provon:task-notifications:${projectId}:${userId}`;
}

export function taskNotificationsEnabled(projectId: string, userId: string): boolean {
  try {
    return localStorage.getItem(preferenceKey(projectId, userId)) === 'on';
  } catch {
    return false;
  }
}

export function setTaskNotificationsEnabled(
  projectId: string,
  userId: string,
  enabled: boolean,
): void {
  localStorage.setItem(preferenceKey(projectId, userId), enabled ? 'on' : 'off');
}
