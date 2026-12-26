// Painting the plumage takes most of a second; here it runs beside the game instead of stalling a frame.
import { paintPlumageAtlas } from '../../bird/plumage-paint'

interface WorkerScope {
  onmessage: ((event: MessageEvent) => void) | null
  postMessage(message: unknown, transfer: Transferable[]): void
}

const scope = self as unknown as WorkerScope

scope.onmessage = () => {
  const bytes = paintPlumageAtlas()
  scope.postMessage(bytes, [bytes.buffer])
}
