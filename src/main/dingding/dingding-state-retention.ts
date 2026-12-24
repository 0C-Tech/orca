export function rememberLatest<T>(
  entries: Map<string, T>,
  key: string,
  value: T,
  limit: number
): void {
  entries.delete(key)
  entries.set(key, value)
  for (const oldest of entries.keys()) {
    if (entries.size <= limit) {
      break
    }
    entries.delete(oldest)
  }
}

export function removeMatching<T>(entries: Map<string, T>, matches: (entry: T) => boolean): number {
  const before = entries.size
  for (const [key, entry] of entries) {
    if (matches(entry)) {
      entries.delete(key)
    }
  }
  return before - entries.size
}
