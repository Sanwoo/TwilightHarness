import { startBrowserFixture } from '../test/fixtures/browser.ts'

const fixture = await startBrowserFixture()
console.log(`Synthetic business fixture: ${fixture.origin}/login (demo / fixture-only)`)
/** Stop only this invocation's loopback fixture. */
const stop = async (): Promise<void> => {
  await fixture.close()
  process.exit(0)
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
