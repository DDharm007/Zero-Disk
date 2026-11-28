import { invoke } from "@tauri-apps/api/core";
import type { IpcPing, TerminalIdentity } from "../types/identity";
import type { AppSettings } from "../types/settings";

export type StructuredIpcError = {
  code?: string;
  message?: string;
};

export function extractErrorMessage(error: unknown, fallback = "An unexpected error occurred."): string {
  if (typeof error === "string" && error.trim().length > 0) {
    return error;
  }
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  if (typeof error === "object" && error !== null && "message" in error) {
    const maybeMessage = (error as StructuredIpcError).message;
    if (typeof maybeMessage === "string" && maybeMessage.trim().length > 0) {
      return maybeMessage;
    }
  }
  return fallback;
}

export function pingBackend(): Promise<IpcPing> {
  return invoke<IpcPing>("ipc_ping");
}

export function getIdentity(): Promise<TerminalIdentity> {
  return invoke<TerminalIdentity>("get_identity");
}

export function setDisplayName(displayName: string): Promise<TerminalIdentity> {
  return invoke<TerminalIdentity>("set_display_name", { displayName });
}

export function getSettings(): Promise<AppSettings> {
  return invoke<AppSettings>("get_settings");
}

export function updateSettings(settings: AppSettings): Promise<AppSettings> {
  return invoke<AppSettings>("update_settings", { settings });
}
