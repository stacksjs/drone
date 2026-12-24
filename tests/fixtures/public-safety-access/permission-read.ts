/** Whether normalized SQL is the framework's live read of a user's direct permissions. */
export function isPermissionRead(sql: string): boolean {
  return sql.startsWith('select') && /\sfrom permissions\s/.test(sql) && sql.includes('user_permissions')
}
