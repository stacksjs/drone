import { createBqbRbacStore } from '@stacksjs/auth/rbac-store-bqb'

// The store remembers only that its tables exist. Each call reads the permission rows again, in the
// active transaction. A new store per check would also repeat the table lookups for every live event.
const store = createBqbRbacStore()

export async function livePermissions(userId: number) {
  if (!store.getUserPermissions) throw new Error('Native permission resolution is unavailable')
  return store.getUserPermissions(userId)
}
