import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsView } from "../../src/features/settings/SettingsView";
import type { AppSettings } from "../../src/types/settings";

const mockInvoke = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

const defaultSettings: AppSettings = {
  theme: "system",
  language: "en",
  chunkSizeBytes: 4 * 1024 * 1024,
  ramBufferBytes: 32 * 1024 * 1024,
  concurrentTransfers: 2,
  maxRetries: 3,
  defaultViewMode: "list",
  sortBy: "name",
  sortDirection: "asc",
  confirmDelete: true,
  cacheTtlSeconds: 30,
  googleClientId: null,
  googleClientSecret: null,
  onedriveClientId: null,
};

describe("Milestone 12 Settings & Theme", () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    localStorage.clear();
    let meta = document.querySelector('meta[name="color-scheme"]');
    if (!meta) {
      meta = document.createElement("meta");
      meta.setAttribute("name", "color-scheme");
      document.head.appendChild(meta);
    }
    meta.setAttribute("content", "light dark");
  });

  it("switches theme meta/localStorage, saves settings, and clears metadata cache", async () => {
    const user = userEvent.setup();
    mockInvoke.mockImplementation(async (cmd: string, payload?: { settings?: AppSettings }) => {
      if (cmd === "update_settings") return payload?.settings ?? defaultSettings;
      if (cmd === "clear_metadata_cache") return undefined;
      return defaultSettings;
    });

    render(<SettingsView initialSettings={defaultSettings} />);

    await user.click(screen.getByRole("button", { name: "dark" }));
    expect(localStorage.getItem("zerodisk:color-scheme")).toBe("dark");
    expect(document.querySelector('meta[name="color-scheme"]')?.getAttribute("content")).toBe("dark");

    await user.click(screen.getByRole("button", { name: "Clear Metadata Cache" }));
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith("clear_metadata_cache");
      expect(screen.getByText("Metadata cache cleared.")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Save Settings" }));
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith("update_settings", {
        settings: expect.objectContaining({ theme: "dark" }),
      });
      expect(screen.getByText("Settings saved.")).toBeInTheDocument();
    });
  });
});
