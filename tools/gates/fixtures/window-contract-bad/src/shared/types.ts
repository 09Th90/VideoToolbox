// @version 4.26.0

export interface WinControlsApi {
  minimize(): void
  toggleMaximize(): void
  close(): void
  onMaximizedChange(cb: (maximized: boolean) => void): () => void
}
