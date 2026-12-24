import { open } from "node:fs/promises";
import path from "node:path";
import type { CheckEvidence } from "@ash/shared";
import { defineCheck } from "../types";

const EXECUTABLE_EXTENSIONS = new Set([
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".appimage",
  ".dmg",
  ".pkg",
  ".msi",
  ".deb",
  ".rpm",
  ".apk",
  ".aab",
  ".ipa",
  ".jar",
  ".war",
  ".elf",
  ".out",
  ".com",
  ".scr",
  ".pif",
  ".sys",
  ".drv",
]);

const SKIP_BINARY_SNIFF_EXTENSIONS = new Set([
  ".md", ".txt", ".json", ".yaml", ".yml", ".toml", ".xml", ".csv",
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".rs", ".go",
  ".c", ".h", ".cc", ".cpp", ".hpp", ".cs", ".java", ".kt", ".swift",
  ".rb", ".php", ".html", ".htm", ".css", ".scss", ".svg", ".sh", ".sql",
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".mp4", ".webm", ".mp3", ".wav", ".ogg",
  ".pdf", ".woff", ".woff2", ".ttf", ".otf",
]);

async function detectBinaryExecutable(absPath: string): Promise<string | null> {
  let handle;
  try {
    handle = await open(absPath, "r");
    const buf = Buffer.alloc(64);
    const { bytesRead } = await handle.read(buf, 0, 64, 0);
    if (bytesRead < 4) return null;

    // ELF: \x7fELF
    if (buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) {
      return "ELF binary";
    }

    // Mach-O 32/64-bit (both endians) and universal binary
    const magic = buf.readUInt32BE(0);
    if (
      magic === 0xfeedface ||
      magic === 0xcefaedfe ||
      magic === 0xfeedfacf ||
      magic === 0xcffaedfe
    ) {
      return "Mach-O binary";
    }

    // Windows PE/MZ (verify PE signature offset if present to avoid false positives)
    if (buf[0] === 0x4d && buf[1] === 0x5a && bytesRead >= 64) {
      const peOffset = buf.readUInt32LE(0x3c);
      if (peOffset > 0 && peOffset < 4096) {
        const peSig = Buffer.alloc(4);
        const res = await handle.read(peSig, 0, 4, peOffset);
        if (
          res.bytesRead === 4 &&
          peSig[0] === 0x50 &&
          peSig[1] === 0x45 &&
          peSig[2] === 0x00 &&
          peSig[3] === 0x00
        ) {
          return "PE/Windows executable";
        }
      }
    }

    return null;
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

export const committedExecutablesCheck = defineCheck({
  id: "committed-executables",
  title: "Executables committed to repository",
  description: "Checks tracked files for committed binary executables or installer packages.",
  tier: "static",
  severity: "info",
  requires: ["repo"],
  async run({ repo }) {
    if (!repo) {
      return { status: "skip", summary: "Repository was not cloned." };
    }

    const files = await repo.listFiles();
    const findings: Array<{ file: string; reason: string }> = [];

    for (const file of files) {
      const ext = path.posix.extname(file).toLowerCase();
      if (EXECUTABLE_EXTENSIONS.has(ext)) {
        findings.push({ file, reason: `extension ${ext}` });
        continue;
      }

      if (ext && SKIP_BINARY_SNIFF_EXTENSIONS.has(ext)) {
        continue;
      }

      const detected = await detectBinaryExecutable(path.join(repo.path, file));
      if (detected) {
        findings.push({ file, reason: detected });
      }
    }

    if (findings.length === 0) {
      return {
        status: "pass",
        summary: `No committed executables found across ${files.length} tracked file(s).`,
      };
    }

    const evidence: CheckEvidence[] = findings.slice(0, 20).map((f) => ({
      type: "text",
      label: "executable",
      value: `${f.file} (${f.reason})`,
    }));
    if (findings.length > 20) {
      evidence.push({
        type: "text",
        label: "truncated",
        value: `...and ${findings.length - 20} more`,
      });
    }

    return {
      status: "warn",
      summary: `Found ${findings.length} committed executable/binary file(s).`,
      evidence,
    };
  },
});
