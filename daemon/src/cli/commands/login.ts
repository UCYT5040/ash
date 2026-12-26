import type { Command } from "commander";
import { AriAdapter } from "../../ari/adapter";
import { deleteAriCookie, normalizeCookie, saveAriCookie } from "../../config/credentials";
import { UsageError, type CliContext } from "../context";

async function readStdinAll(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function promptHidden(label: string): Promise<string> {
  const stdin = process.stdin;
  const stderr = process.stderr;

  stderr.write(label);

  if (typeof stdin.setRawMode !== "function") {
    throw new UsageError("Interactive hidden prompt is unavailable; pipe the cookie with --cookie-stdin.");
  }

  const wasRaw = Boolean(stdin.isRaw);
  stdin.setRawMode(true);
  stdin.resume();

  return await new Promise<string>((resolve, reject) => {
    let buffer = "";

    const cleanup = () => {
      stdin.off("data", onData);
      stdin.setRawMode(wasRaw);
      stdin.pause();
    };

    const finish = () => {
      cleanup();
      stderr.write("\n");
      resolve(buffer);
    };

    const abort = () => {
      cleanup();
      stderr.write("\n");
      reject(new UsageError("Login cancelled."));
    };

    const onData = (chunk: Buffer | string) => {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      for (const char of text) {
        if (char === "\r" || char === "\n") {
          finish();
          return;
        }
        if (char === "\u0003") {
          abort();
          return;
        }
        if (char === "\u0004") {
          if (buffer.length > 0) {
            finish();
          } else {
            abort();
          }
          return;
        }
        if (char === "\u007f" || char === "\b") {
          if (buffer.length > 0) {
            buffer = buffer.slice(0, -1);
          }
          continue;
        }
        // Ignore other control characters.
        if (char.charCodeAt(0) < 0x20) {
          continue;
        }
        buffer += char;
      }
    };

    stdin.on("data", onData);
  });
}

interface LoginCommandOptions {
  cookieStdin?: boolean;
  verify?: boolean;
}

export function registerLoginCommands(
  program: Command,
  getContext: () => CliContext,
): void {
  program
    .command("login")
    .description("Store and verify your Ari session cookie")
    .option("--cookie-stdin", "read the Ari session cookie from stdin")
    .option("--no-verify", "skip verifying the cookie against Ari before saving")
    .action(async (opts: LoginCommandOptions) => {
      const ctx = getContext();
      const shouldReadStdin = Boolean(opts.cookieStdin) || !process.stdin.isTTY;

      const rawCookie = shouldReadStdin
        ? await readStdinAll()
        : await promptHidden("Ari session cookie (ari_session=<value>, input hidden): ");

      const cookie = normalizeCookie(rawCookie);
      const baseUrl = await ctx.getBaseUrl();

      const shouldVerify = opts.verify !== false;
      let programCount: number | null = null;
      if (shouldVerify) {
        ctx.output.info(`Verifying session against ${baseUrl}...`);
        const adapter = new AriAdapter({ baseUrl, cookie });
        const verification = await adapter.verifySession();
        programCount = verification.programCount;
      }

      const saved = await saveAriCookie(cookie);
      if (saved.warning) {
        ctx.output.warn(saved.warning);
      }

      const result = {
        ok: true,
        backend: saved.backend,
        baseUrl,
        verified: shouldVerify,
        programCount,
        ...(saved.filePath ? { filePath: saved.filePath } : {}),
      };

      ctx.output.data(result, (res) => {
        const location = res.backend === "keychain" ? "OS secret store" : res.filePath ?? "credentials file";
        const verifiedNote = res.verified
          ? res.programCount !== null
            ? ` (verified, ${res.programCount} program${res.programCount === 1 ? "" : "s"})`
            : " (verified)"
          : " (unverified)";
        return `Saved Ari session cookie to ${location}${verifiedNote}.`;
      });
    });

  program
    .command("logout")
    .description("Remove stored Ari session credentials")
    .action(async () => {
      const ctx = getContext();
      const result = await deleteAriCookie();

      for (const warning of result.warnings) {
        ctx.output.warn(warning);
      }

      ctx.output.data(result, (res) => {
        const parts: string[] = [];
        if (res.deletedFromKeychain) parts.push("OS secret store");
        if (res.deletedFromFile) parts.push("credentials file");
        if (parts.length === 0) {
          return "No stored Ari credentials were found.";
        }
        return `Removed Ari credentials from ${parts.join(" and ")}.`;
      });
    });
}
