
export interface WinControlsApi {
  minimize(): void
  toggleMaximize(): void
  close(): void
  onMaximizedChange(cb: (maximized: boolean) => void): () => void
}
