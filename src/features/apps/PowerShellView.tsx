import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  execPowerShell,
  extractErrorMessage,
  vfsCopySameProvider,
  vfsCreateDir,
  vfsDelete,
  vfsListDir,
  vfsMove,
  vfsReadFileBytes,
  vfsRename,
  vfsWriteFileBytes,
} from "../../services/ipc";
import type { CloudFile } from "../../types/filesystem";
import type { ProviderRecord } from "../../types/providers";
import { formatBytes } from "../../utils/format";
import { base64ToUint8, uint8ToBase64 } from "./officeCodecs";

type TerminalEntry = {
  id: string;
  prompt: string;
  command: string;
  output: string;
  isError?: boolean;
};

type PowerShellViewProps = {
  providers: ProviderRecord[];
  onOpenCloudFile: (item: CloudFile) => void;
  onMutated: () => void;
};

export function driveLettersForProviders(
  providers: ProviderRecord[],
): { letter: string; provider: ProviderRecord }[] {
  const preferred: Record<string, string> = {
    google_drive: "G",
    portal_google_drive: "G",
    dropbox: "D",
    portal_dropbox: "D",
    onedrive: "O",
    portal_onedrive: "O",
    terabox: "T",
    portal_terabox: "T",
    webdav: "W",
  };
  const used = new Set<string>(["C"]);
  return providers.map((p) => {
      let letter = preferred[p.providerType] ?? "Z";
      if (used.has(letter)) {
        for (const cand of "EFGHIJKLMNOPQRSTUVWXYZ") {
          if (!used.has(cand)) {
            letter = cand;
            break;
          }
        }
      }
      used.add(letter);
      return { letter, provider: p };
    });
}

export function PowerShellView({
  providers,
  onOpenCloudFile,
  onMutated,
}: PowerShellViewProps) {
  const drives = useMemo(() => driveLettersForProviders(providers), [providers]);
  const [activeDrive, setActiveDrive] = useState<string>("C");
  const [localCwd, setLocalCwd] = useState<string>("C:\\");
  const [cloudStack, setCloudStack] = useState<{ id: string; name: string }[]>([
    { id: "root", name: "" },
  ]);
  const [blueTheme, setBlueTheme] = useState(false);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState(-1);
  const [entries, setEntries] = useState<TerminalEntry[]>([
    {
      id: "boot",
      prompt: "",
      command: "",
      output:
        "ZeroDisk PowerShell 7 Compatible Shell\nType Windows PowerShell commands on C:\\, or switch to a Cloud Drive (e.g. 'cd G:', 'cd W:', 'Get-PSDrive', 'ls', 'mkdir Docs', 'notepad notes.txt').",
    },
  ]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [entries]);

  const activeCloudDrive = drives.find((d) => d.letter === activeDrive)?.provider ?? null;
  const currentPrompt =
    activeDrive === "C"
      ? `PS ${localCwd}>`
      : `PS ${activeDrive}:\\${cloudStack
          .slice(1)
          .map((s) => s.name)
          .join("\\")}>`;

  function appendEntry(prompt: string, command: string, output: string, isError = false) {
    setEntries((prev) => [
      ...prev,
      { id: `${Date.now()}-${Math.random()}`, prompt, command, output, isError },
    ]);
  }

  async function runCloudCommand(raw: string): Promise<boolean> {
    if (!activeCloudDrive) return false;
    const trimmed = raw.trim();
    const parts = trimmed.match(/(?:[^\s"]+|"[^"]*")+/g)?.map((s) => s.replace(/^"|"$/g, "")) ?? [];
    const cmd = (parts[0] ?? "").toLowerCase();
    const arg1 = parts[1];
    const arg2 = parts[2];
    const cwdId = cloudStack[cloudStack.length - 1]?.id ?? "root";

    if (cmd === "cls" || cmd === "clear") {
      setEntries([]);
      return true;
    }

    if (cmd === "get-psdrive" || cmd === "drives") {
      const lines = [
        "Name   Used        Provider        Root",
        "----   ----        --------        ----",
        "C      Local       WindowsFS       C:\\",
        ...drives.map(
          (d) =>
            `${d.letter.padEnd(6)} ${formatBytes(d.provider.usedBytes).padEnd(11)} ${d.provider.displayName.slice(0, 14).padEnd(15)} ${d.letter}:\\`,
        ),
      ];
      appendEntry(currentPrompt, raw, lines.join("\n"));
      return true;
    }

    if (cmd === "pwd" || cmd === "gl" || cmd === "get-location") {
      appendEntry(currentPrompt, raw, `${activeDrive}:\\${cloudStack.slice(1).map((s) => s.name).join("\\")}`);
      return true;
    }

    if (cmd === "help") {
      appendEntry(
        currentPrompt,
        raw,
        "Cloud Drive Cmdlets: ls/dir, cd <folder|..|/>, pwd, mkdir <name>, rm/del <name>, cat <file>, Set-Content <file> \"text\", mv <src> <folder>, cp <src> <folder>, ren <old> <new>, notepad <file>, open <file>, Get-PSDrive, C: (return to Windows PowerShell)",
      );
      return true;
    }

    const page = await vfsListDir({
      providerId: activeCloudDrive.id,
      directoryId: cwdId,
      limit: 200,
      forceRefresh: true,
    });

    if (cmd === "ls" || cmd === "dir" || cmd === "gci" || cmd === "get-childitem") {
      if (page.items.length === 0) {
        appendEntry(currentPrompt, raw, "(Directory is empty)");
        return true;
      }
      const rows = [
        "Mode    LastWriteTime        Length Name",
        "----    -------------        ------ ----",
        ...page.items.map((it) => {
          const mode = it.isDirectory ? "d-----" : "-a----";
          const dt = (it.modifiedAt ?? "").slice(0, 16).padEnd(16);
          const len = (it.isDirectory ? "" : String(it.size ?? 0)).padStart(10);
          return `${mode}  ${dt} ${len} ${it.name}`;
        }),
      ];
      appendEntry(currentPrompt, raw, rows.join("\n"));
      return true;
    }

    if (cmd === "cd" || cmd === "sl" || cmd === "set-location") {
      if (!arg1 || arg1 === "/" || arg1 === "\\") {
        setCloudStack([{ id: activeCloudDrive.rootIdentifier || "root", name: "" }]);
        appendEntry(currentPrompt, raw, "");
        return true;
      }
      if (arg1 === "..") {
        if (cloudStack.length > 1) setCloudStack((s) => s.slice(0, -1));
        appendEntry(currentPrompt, raw, "");
        return true;
      }
      const match = page.items.find(
        (i) => i.isDirectory && i.name.toLowerCase() === arg1.toLowerCase(),
      );
      if (!match) {
        appendEntry(currentPrompt, raw, `cd: Cannot find cloud folder '${arg1}'`, true);
        return true;
      }
      setCloudStack((s) => [...s, { id: match.id, name: match.name }]);
      appendEntry(currentPrompt, raw, "");
      return true;
    }

    if (cmd === "mkdir" || cmd === "md") {
      if (!arg1) {
        appendEntry(currentPrompt, raw, "mkdir: folder name is required", true);
        return true;
      }
      await vfsCreateDir({ providerId: activeCloudDrive.id, parentId: cwdId, name: arg1 });
      onMutated();
      appendEntry(currentPrompt, raw, `Created cloud folder ${arg1}`);
      return true;
    }

    if (cmd === "rm" || cmd === "del" || cmd === "ri" || cmd === "remove-item") {
      const target = page.items.find((i) => i.name.toLowerCase() === (arg1 ?? "").toLowerCase());
      if (!target) {
        appendEntry(currentPrompt, raw, `Remove-Item: Cannot find '${arg1}'`, true);
        return true;
      }
      await vfsDelete({ providerId: activeCloudDrive.id, itemId: target.id, permanent: false });
      onMutated();
      appendEntry(currentPrompt, raw, `Removed ${target.name}`);
      return true;
    }

    if (cmd === "cat" || cmd === "gc" || cmd === "get-content" || cmd === "type") {
      const target = page.items.find((i) => !i.isDirectory && i.name.toLowerCase() === (arg1 ?? "").toLowerCase());
      if (!target) {
        appendEntry(currentPrompt, raw, `Get-Content: File '${arg1}' not found`, true);
        return true;
      }
      const payload = await vfsReadFileBytes({ providerId: activeCloudDrive.id, itemId: target.id });
      const text = new TextDecoder("utf-8", { fatal: false }).decode(base64ToUint8(payload.dataBase64));
      appendEntry(currentPrompt, raw, text);
      return true;
    }

    if (cmd === "set-content" || cmd === "sc" || cmd === "touch" || cmd === "ni") {
      if (!arg1) {
        appendEntry(currentPrompt, raw, "Filename required.", true);
        return true;
      }
      const bodyText = parts.slice(2).join(" ");
      const existing = page.items.find((i) => !i.isDirectory && i.name.toLowerCase() === arg1.toLowerCase());
      await vfsWriteFileBytes({
        providerId: activeCloudDrive.id,
        parentId: cwdId,
        existingItemId: existing?.id ?? null,
        name: arg1,
        mimeType: "text/plain",
        dataBase64: uint8ToBase64(new TextEncoder().encode(bodyText)),
      });
      onMutated();
      appendEntry(currentPrompt, raw, `Wrote ${arg1}`);
      return true;
    }

    if (cmd === "ren" || cmd === "rename-item") {
      const target = page.items.find((i) => i.name.toLowerCase() === (arg1 ?? "").toLowerCase());
      if (!target || !arg2) {
        appendEntry(currentPrompt, raw, "Usage: ren <existing> <new-name>", true);
        return true;
      }
      await vfsRename({ providerId: activeCloudDrive.id, itemId: target.id, newName: arg2 });
      onMutated();
      appendEntry(currentPrompt, raw, `Renamed ${target.name} -> ${arg2}`);
      return true;
    }

    if ((cmd === "mv" || cmd === "move" || cmd === "cp" || cmd === "copy") && arg1 && arg2) {
      const src = page.items.find((i) => i.name.toLowerCase() === arg1.toLowerCase());
      const dstDir = page.items.find((i) => i.isDirectory && i.name.toLowerCase() === arg2.toLowerCase());
      if (!src || !dstDir) {
        appendEntry(currentPrompt, raw, "Source item or destination subfolder not found in current folder.", true);
        return true;
      }
      if (cmd === "mv" || cmd === "move") {
        await vfsMove({ providerId: activeCloudDrive.id, itemId: src.id, destinationParentId: dstDir.id });
      } else {
        await vfsCopySameProvider({ providerId: activeCloudDrive.id, itemId: src.id, destinationParentId: dstDir.id });
      }
      onMutated();
      appendEntry(currentPrompt, raw, `${cmd} ${src.name} -> ${dstDir.name}`);
      return true;
    }

    if ((cmd === "notepad" || cmd === "open") && arg1) {
      const target = page.items.find((i) => i.name.toLowerCase() === arg1.toLowerCase());
      if (!target) {
        appendEntry(currentPrompt, raw, `Cannot find '${arg1}'`, true);
        return true;
      }
      onOpenCloudFile(target);
      appendEntry(currentPrompt, raw, `Opened ${target.name} in ZeroDisk`);
      return true;
    }

    appendEntry(
      currentPrompt,
      raw,
      `'${cmd}' is not a Cloud Drive cmdlet. Type 'help' or switch to 'C:' for full Windows PowerShell.`,
      true,
    );
    return true;
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const raw = input.trim();
    if (!raw || busy) return;

    setInput("");
    setHistory((h) => [raw, ...h.slice(0, 49)]);
    setHistoryIdx(-1);

    const driveSwitch = raw.match(/^(?:cd\s+|sl\s+)?([A-Z]):[\\/]?$/i);
    if (driveSwitch) {
      const letter = driveSwitch[1].toUpperCase();
      if (letter === "C") {
        setActiveDrive("C");
        appendEntry(currentPrompt, raw, "");
        return;
      }
      const match = drives.find((d) => d.letter === letter);
      if (match) {
        setActiveDrive(letter);
        setCloudStack([{ id: match.provider.rootIdentifier || "root", name: "" }]);
        appendEntry(currentPrompt, raw, `Mounted ${match.provider.displayName} (${letter}:)`);
        return;
      }
      appendEntry(currentPrompt, raw, `Drive ${letter}: is not connected.`, true);
      return;
    }

    setBusy(true);
    try {
      if (activeDrive !== "C") {
        await runCloudCommand(raw);
      } else {
        const lower = raw.toLowerCase();
        if (lower === "cls" || lower === "clear") {
          setEntries([]);
          return;
        }
        if (lower === "get-psdrive") {
          const ps = await execPowerShell(raw, localCwd);
          const extra = drives
            .map(
              (d) =>
                `${d.letter.padEnd(14)} ZeroDiskCloud  ${formatBytes(d.provider.usedBytes)} / ${formatBytes(d.provider.totalBytes)} (${d.provider.displayName})`,
            )
            .join("\n");
          setLocalCwd(ps.cwd || localCwd);
          appendEntry(currentPrompt, raw, [ps.stdout, extra].filter(Boolean).join("\n"));
          return;
        }
        const ps = await execPowerShell(raw, localCwd);
        setLocalCwd(ps.cwd || localCwd);
        const combined = [ps.stdout, ps.stderr].filter(Boolean).join("\n");
        appendEntry(currentPrompt, raw, combined, ps.exitCode !== 0 && ps.stderr.length > 0);
      }
    } catch (err) {
      appendEntry(currentPrompt, raw, extractErrorMessage(err, "PowerShell execution failed."), true);
    } finally {
      setBusy(false);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }

  return (
    <div
      className={`flex min-h-0 flex-1 flex-col font-mono text-xs ${
        blueTheme ? "bg-[#012456] text-[#F3F4F6]" : "bg-[#0C0C10] text-[#E4E4E7]"
      }`}
      onClick={() => inputRef.current?.focus()}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-panel-2 px-4 py-2 font-sans">
        <div className="flex items-center gap-2">
          <i aria-hidden="true" className="fa-solid fa-terminal text-accent" />
          <span className="text-xs font-medium text-ink">Windows PowerShell &amp; Cloud Shell</span>
          <div className="ml-2 flex items-center gap-1">
            <button
              className={`rounded px-2 py-0.5 text-[11px] ${
                activeDrive === "C" ? "bg-accent text-white" : "border border-line text-muted hover:text-ink"
              }`}
              onClick={() => setActiveDrive("C")}
              type="button"
            >
              C:\ (Windows)
            </button>
            {drives.map((d) => (
              <button
                key={d.provider.id}
                className={`rounded px-2 py-0.5 text-[11px] ${
                  activeDrive === d.letter ? "bg-accent text-white" : "border border-line text-muted hover:text-ink"
                }`}
                onClick={() => {
                  setActiveDrive(d.letter);
                  setCloudStack([{ id: d.provider.rootIdentifier || "root", name: "" }]);
                }}
                type="button"
              >
                {d.letter}:\ ({d.provider.displayName.split(" ")[0]})
              </button>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            className="rounded border border-line bg-panel px-2 py-0.5 text-[11px] text-ink hover:border-accent"
            onClick={() => setBlueTheme((b) => !b)}
            type="button"
          >
            {blueTheme ? "Obsidian" : "Classic Blue"}
          </button>
          <button
            className="rounded border border-line bg-panel px-2 py-0.5 text-[11px] text-ink hover:border-accent"
            onClick={() => setEntries([])}
            type="button"
          >
            Clear
          </button>
        </div>
      </div>

      <div ref={scrollRef} className="min-h-0 flex-1 select-text overflow-y-auto p-4 leading-6">
        {entries.map((entry) => (
          <div key={entry.id} className="mb-2">
            {entry.command ? (
              <div>
                <span className="text-accent">{entry.prompt} </span>
                <span className="font-medium text-white">{entry.command}</span>
              </div>
            ) : null}
            {entry.output ? (
              <pre
                className={`whitespace-pre-wrap break-words font-mono text-xs ${
                  entry.isError ? "text-[#F87171]" : "opacity-90"
                }`}
              >
                {entry.output}
              </pre>
            ) : null}
          </div>
        ))}

        <form className="flex items-center gap-2" onSubmit={(e) => void handleSubmit(e)}>
          <span className="shrink-0 text-accent">{currentPrompt}</span>
          <input
            ref={inputRef}
            aria-label="PowerShell command input"
            autoFocus
            className="min-w-0 flex-1 bg-transparent font-mono text-xs text-white outline-none"
            disabled={busy}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowUp") {
                e.preventDefault();
                const nextIdx = Math.min(history.length - 1, historyIdx + 1);
                if (history[nextIdx] !== undefined) {
                  setHistoryIdx(nextIdx);
                  setInput(history[nextIdx]);
                }
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                const nextIdx = historyIdx - 1;
                if (nextIdx < 0) {
                  setHistoryIdx(-1);
                  setInput("");
                } else if (history[nextIdx] !== undefined) {
                  setHistoryIdx(nextIdx);
                  setInput(history[nextIdx]);
                }
              }
            }}
            placeholder={busy ? "Running…" : "Type PowerShell command…"}
            value={input}
          />
        </form>
      </div>
    </div>
  );
}
