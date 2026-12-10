// SQLite can briefly be busy while a scan and worker both commit. Retry writes,
// never the external process or other work performed outside the transaction.
export async function databaseWrite<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await work() }
    catch (error) {
      const code = (error as { code?: string }).code
      if (attempt >= 4 || !['P1008', 'P2034', 'P2028'].includes(code || '')) throw error
      await new Promise(resolve => setTimeout(resolve, 50 * 2 ** attempt))
    }
  }
}
