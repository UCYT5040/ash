import type { Command } from "commander";
import { detectAcpProviders } from "../../acp/providers";
import { AriAdapter } from "../../ari/adapter";
import { getGitVersion } from "../../checks/repo";
import { CREDENTIAL_ENV_VAR, type LoadedCredential } from "../../config/credentials";
import { resolveAcpConfig, resolveRunnerConfig } from "../../config/store";
import { detectBottlesCli, listBottlesDetailed } from "../../runner/bottles";
import { findChromiumBinary, getChromiumVersion } from "../../runner/chromium";
import { detectContainerRuntime } from "../../runner/resolve";
import type { CliContext } from "../context";

export type CheckStatus = "ok" | "warn" | "fail";

export interface DoctorCheck {
  name: string;
  status: CheckStatus;
  detail: string;
}

export interface DoctorReport {
  ok: boolean;
  checks: DoctorCheck[];
}

function formatMode(mode: number): string {
  return `0${mode.toString(8).padStart(3, "0")}`;
}

export async function collectDoctorReport(ctx: CliContext): Promise<DoctorReport> {
      const checks: DoctorCheck[] = [];

      // 1. Bun runtime
      checks.push({
        name: "bun",
        status: "ok",
        detail: `Bun ${Bun.version}`,
      });

      // 2. Git binary (required for cloning submission repositories)
      const gitVersion = await getGitVersion();
      if (gitVersion) {
        checks.push({
          name: "git",
          status: "ok",
          detail: gitVersion,
        });
      } else {
        checks.push({
          name: "git",
          status: "fail",
          detail: "git binary not found in PATH (required for repo-based checks)",
        });
      }

      // 3. Config file & Zod validity
      let baseUrl: string | undefined;
      try {
        await ctx.loadConfig();
        baseUrl = await ctx.getBaseUrl();
        const configPath = ctx.getConfigPath();
        const fileExists = await Bun.file(configPath).exists();
        checks.push({
          name: "config",
          status: "ok",
          detail: fileExists
            ? `${configPath} valid (ariBaseUrl=${baseUrl})`
            : `no config file at ${configPath}; using defaults (ariBaseUrl=${baseUrl})`,
        });
      } catch (err) {
        checks.push({
          name: "config",
          status: "fail",
          detail: err instanceof Error ? err.message : String(err),
        });
      }

      // 3. Credentials source & permissions
      let credential: LoadedCredential | null = null;
      try {
        credential = await ctx.loadCredential();
        if (!credential) {
          checks.push({
            name: "credentials",
            status: "fail",
            detail: `no Ari session cookie found (run \`ash login\` or set ${CREDENTIAL_ENV_VAR})`,
          });
        } else if (credential.source === "env") {
          checks.push({
            name: "credentials",
            status: "ok",
            detail: `loaded from ${CREDENTIAL_ENV_VAR} environment variable`,
          });
        } else if (credential.source === "keychain") {
          checks.push({
            name: "credentials",
            status: "ok",
            detail: "loaded from OS secret store (Bun.secrets)",
          });
        } else {
          const modeInfo = credential.fileMode !== undefined ? ` (mode ${formatMode(credential.fileMode)})` : "";
          const insecure =
            credential.fileMode !== undefined && (credential.fileMode & 0o077) !== 0;
          const reason = credential.keychainError ? `; keychain error: ${credential.keychainError}` : "";
          checks.push({
            name: "credentials",
            status: "warn",
            detail: insecure
              ? `loaded from plaintext file ${credential.filePath}${modeInfo} — permissions are too open, run chmod 600${reason}`
              : `loaded from plaintext fallback file ${credential.filePath}${modeInfo}${reason}`,
          });
        }
      } catch (err) {
        checks.push({
          name: "credentials",
          status: "fail",
          detail: err instanceof Error ? err.message : String(err),
        });
      }

      // 4. Live Ari authentication & reachability
      if (!credential) {
        checks.push({
          name: "ari-auth",
          status: "warn",
          detail: "skipped (no credentials configured)",
        });
      } else if (!baseUrl) {
        checks.push({
          name: "ari-auth",
          status: "warn",
          detail: "skipped (invalid config)",
        });
      } else {
        try {
          const adapter = new AriAdapter({ baseUrl, cookie: credential.value });
          const result = await adapter.verifySession();
          const countNote =
            result.programCount !== null
              ? `, ${result.programCount} program${result.programCount === 1 ? "" : "s"}`
              : "";
          checks.push({
            name: "ari-auth",
            status: "ok",
            detail: `authenticated against ${result.baseUrl}${countNote}`,
          });
        } catch (err) {
          checks.push({
            name: "ari-auth",
            status: "fail",
            detail: err instanceof Error ? err.message : String(err),
          });
        }
      }

      // 5. Decision provider (optional; warns when unconfigured)
      try {
        const resolution = await ctx.getDecisionClient();
        if (!resolution.config) {
          checks.push({
            name: "decisions",
            status: "warn",
            detail: "not configured (run `ash decisions login` to enable Jev/Gemini checks)",
          });
        } else if (!resolution.credential) {
          checks.push({
            name: "decisions",
            status: "warn",
            detail: `provider "${resolution.config.provider}" configured, but API key is missing`,
          });
        } else if (resolution.credential.source === "file") {
          const modeInfo =
            resolution.credential.fileMode !== undefined
              ? ` (mode ${formatMode(resolution.credential.fileMode)})`
              : "";
          checks.push({
            name: "decisions",
            status: "warn",
            detail: `${resolution.config.provider}/${resolution.config.model} using plaintext fallback file ${resolution.credential.filePath}${modeInfo}`,
          });
        } else {
          const keySrc =
            resolution.credential.source === "env"
              ? `env ${resolution.credential.envVar}`
              : "OS secret store (Bun.secrets)";
          checks.push({
            name: "decisions",
            status: "ok",
            detail: `${resolution.config.provider}/${resolution.config.model} (${resolution.config.endpoint}, key from ${keySrc})`,
          });
        }
      } catch (err) {
        checks.push({
          name: "decisions",
          status: "warn",
          detail: err instanceof Error ? err.message : String(err),
        });
      }

      // 6. Container runtime (optional; host requires explicit opt-in)
      const runtime = await detectContainerRuntime();
      if (runtime) {
        checks.push({
          name: "runner",
          status: "ok",
          detail: `${runtime.backend}: ${runtime.version}`,
        });
      } else {
        checks.push({
          name: "runner",
          status: "warn",
          detail: "neither podman nor docker found (isolated demos unavailable; host requires --sandbox host)",
        });
      }

      // 7. Chromium (optional; for controlled browser demos)
      const loadedConfig = await ctx.loadConfig().catch(() => ({}));
      const runnerConfig = resolveRunnerConfig(loadedConfig);
      const chromeBinary = findChromiumBinary({ preferred: runnerConfig.chromiumPath });
      if (chromeBinary) {
        const chromeVersion = await getChromiumVersion(chromeBinary);
        checks.push({
          name: "chromium",
          status: "ok",
          detail: chromeVersion ? `${chromeVersion} (${chromeBinary})` : chromeBinary,
        });
      } else {
        checks.push({
          name: "chromium",
          status: "warn",
          detail: "Chrome/Chromium not found (controlled browser demos unavailable)",
        });
      }

      // 8. Bottles (optional; Linux only, no default bottle name)
      if (process.platform === "linux") {
        const bottlesCli = await detectBottlesCli();
        if (!bottlesCli) {
          checks.push({
            name: "bottles",
            status: "warn",
            detail: "bottles-cli not found (Windows exe demos on Linux unavailable)",
          });
        } else {
          const bottles = await listBottlesDetailed(bottlesCli);
          const listNote =
            bottles.length > 0
              ? `available: ${bottles
                  .map((b) =>
                    b.sandboxed === true
                      ? `${b.name} [sandboxed]`
                      : b.sandboxed === false
                        ? `${b.name} [unsandboxed]`
                        : b.name,
                  )
                  .join(", ")}`
              : "no bottles found";
          if (!runnerConfig.bottleName) {
            checks.push({
              name: "bottles",
              status: "warn",
              detail: `${bottlesCli.mode} bottles-cli found (${listNote}); set runner.bottleName in config.json (sandboxed Bottle recommended)`,
            });
          } else {
            const match = bottles.find((b) => b.name === runnerConfig.bottleName);
            if (!match) {
              checks.push({
                name: "bottles",
                status: "warn",
                detail: `${bottlesCli.mode} bottles-cli found, but configured bottle "${runnerConfig.bottleName}" not found (${listNote})`,
              });
            } else if (match.sandboxed === false) {
              checks.push({
                name: "bottles",
                status: "warn",
                detail: `${bottlesCli.mode} bottles-cli, bottle "${match.name}" is NOT sandboxed (enabling sandboxing is recommended)`,
              });
            } else {
              checks.push({
                name: "bottles",
                status: "ok",
                detail: `${bottlesCli.mode} bottles-cli, configured bottle "${match.name}"${match.sandboxed ? " [sandboxed]" : ""} found`,
              });
            }
          }
        }
      }

      // 9. ACP provider & model (optional; no defaults are assumed)
      const detectedAcp = detectAcpProviders();
      const acpConfig = resolveAcpConfig(loadedConfig);
      const acpList =
        detectedAcp.length > 0
          ? detectedAcp.map((p) => p.id).join(", ")
          : "none found";
      if (!acpConfig) {
        checks.push({
          name: "acp",
          status: "warn",
          detail: `not configured (detected: ${acpList}); run \`ash acp set\` to choose provider and model`,
        });
      } else {
        const installed = detectedAcp.some((p) => p.id === acpConfig.provider);
        checks.push({
          name: "acp",
          status: installed ? "ok" : "warn",
          detail: installed
            ? `${acpConfig.provider} / ${acpConfig.model} (detected: ${acpList})`
            : `configured ${acpConfig.provider} / ${acpConfig.model}, but binary not found in PATH (detected: ${acpList})`,
        });
      }

      const hasFailure = checks.some((check) => check.status === "fail");
      return {
        ok: !hasFailure,
        checks,
      };
}

export function registerDoctorCommand(
  program: Command,
  getContext: () => CliContext,
): void {
  program
    .command("doctor")
    .description("Check local configuration, credentials, and Ari connectivity")
    .action(async () => {
      const ctx = getContext();
      const report = await collectDoctorReport(ctx);

      ctx.output.data(report, (rep) =>
        rep.checks
          .map((check) => `[${check.status}] ${check.name}: ${check.detail}`)
          .join("\n"),
      );

      if (!report.ok) {
        process.exitCode = 1;
      }
    });
}
