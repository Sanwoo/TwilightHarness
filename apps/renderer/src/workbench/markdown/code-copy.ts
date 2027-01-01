import { desktopClient, getDesktopBridge } from '../../app/clients/sessions.ts'

/** Copy code through the host bridge when present, falling back to the web clipboard. */
export const copyCodeText = async (text: string): Promise<void> => {
  if (getDesktopBridge()) await desktopClient.copyMessage({ text })
  else await navigator.clipboard.writeText(text)
}
