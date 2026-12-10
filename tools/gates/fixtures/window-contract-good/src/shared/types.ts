// @version 4.22.5

export interface WinControlsApi {
  minimize(): void
  toggleMaximize(): void
  close(): void
  startSystemMove(): void
  snapTo(zone: string): void
  onMaximizedChange(cb: (maximized: boolean) => void): () => void
}
