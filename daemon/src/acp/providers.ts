import type { AcpProvider } from "../config/store";

export interface AcpProviderSpec {
  id: AcpProvider;
  label: string;
  binaries: readonly string[];
  acpArgs: readonly string[];
  modelArgs?: readonly string[];
  supportsModelList: boolean;
}

export const ACP_PROVIDER_SPECS: readonly AcpProviderSpec[] = [
  {
    id: "opencode",
    label: "OpenCode",
    binaries: ["opencode"],
    acpArgs: ["acp"],
    modelArgs: ["models"],
    supportsModelList: true,
  },
  {
    id: "antigravity",
    label: "Antigravity",
    binaries: ["agy", "antigravity"],
    acpArgs: ["acp"],
    supportsModelList: false,
  },
  {
    id: "claude",
    label: "Claude Code",
    binaries: ["claude-code-acp", "claude"],
    acpArgs: [],
    supportsModelList: false,
  },
  {
    id: "grok",
    label: "Grok Build",
    binaries: ["grok"],
    acpArgs: ["agent", "stdio"],
    modelArgs: ["models"],
    supportsModelList: true,
  },
];

export interface DetectedAcpProvider {
  id: AcpProvider;
  label: string;
  binary: string;
  binaryPath: string;
  supportsModelList: boolean;
}

export function getAcpProviderSpec(id: AcpProvider): AcpProviderSpec {
  const spec = ACP_PROVIDER_SPECS.find((item) => item.id === id);
  if (!spec) {
    throw new Error(`Unknown ACP provider "${id}".`);
  }
  return spec;
}

export function detectAcpProviders(
  options: { which?: (cmd: string) => string | null } = {},
): DetectedAcpProvider[] {
  const which = options.which ?? ((cmd: string) => Bun.which(cmd));
  const detected: DetectedAcpProvider[] = [];

  for (const spec of ACP_PROVIDER_SPECS) {
    for (const bin of spec.binaries) {
      const resolved = which(bin);
      if (resolved) {
        detected.push({
          id: spec.id,
          label: spec.label,
          binary: bin,
          binaryPath: resolved,
          supportsModelList: spec.supportsModelList,
        });
        break;
      }
    }
  }

  return detected;
}

export function parseModelListOutput(output: string): string[] {
  const models: string[] = [];
  const seen = new Set<string>();

  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith("Available") || line.startsWith("Fetching")) {
      continue;
    }
    const token = line.split(/\s+/)[0]?.trim() ?? "";
    if (!token || token.startsWith("-") || token.endsWith(":")) {
      continue;
    }
    if (!seen.has(token)) {
      seen.add(token);
      models.push(token);
    }
  }

  return models;
}

export async function listProviderModels(
  provider: AcpProvider,
  options: { which?: (cmd: string) => string | null; timeoutMs?: number } = {},
): Promise<string[]> {
  const spec = getAcpProviderSpec(provider);
  if (!spec.supportsModelList || !spec.modelArgs) {
    return [];
  }

  const which = options.which ?? ((cmd: string) => Bun.which(cmd));
  let binaryPath: string | null = null;
  for (const bin of spec.binaries) {
    const found = which(bin);
    if (found) {
      binaryPath = found;
      break;
    }
  }
  if (!binaryPath) {
    return [];
  }

  try {
    const proc = Bun.spawn([binaryPath, ...spec.modelArgs], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const timeout = setTimeout(() => {
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }, options.timeoutMs ?? 10_000);
    try {
      const [stdout, exitCode] = await Promise.all([
        new Response(proc.stdout as ReadableStream<Uint8Array>).text(),
        proc.exited,
      ]);
      if (exitCode !== 0) return [];
      return parseModelListOutput(stdout);
    } finally {
      clearTimeout(timeout);
    }
  } catch {
    return [];
  }
}

export function buildAcpLaunchArgs(
  provider: AcpProvider,
  binaryPath: string,
  model?: string,
): string[] {
  const spec = getAcpProviderSpec(provider);
  const args: string[] = [binaryPath, ...spec.acpArgs];

  if (model?.trim()) {
    if (provider === "antigravity" || provider === "grok") {
      args.push("--model", model.trim());
    }
  }

  return args;
}
