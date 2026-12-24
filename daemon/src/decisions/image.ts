import sharp from "sharp";
import { DecisionError } from "./types";

export const JEV_MIN_IMAGE_DIM = 280;
export const JEV_MAX_IMAGE_DIM = 1568;
export const MAX_IMAGE_BYTES = 16 * 1024 * 1024; // 16 MiB
const DEFAULT_FETCH_TIMEOUT_MS = 15_000;

export interface FetchedImage {
  data: Uint8Array;
  mimeType: string;
}

export interface NormalizedJevImage {
  data: Uint8Array;
  format: "png" | "jpeg";
  width: number;
  height: number;
}

function sniffImageMime(bytes: Uint8Array): string | null {
  if (bytes.length < 12) return null;
  // PNG
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  // JPEG
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  // GIF
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return "image/gif";
  }
  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

export interface FetchImageOptions {
  signal?: AbortSignal;
  maxBytes?: number;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export async function fetchImage(
  rawUrl: string,
  options: FetchImageOptions = {},
): Promise<FetchedImage> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch (err) {
    throw new DecisionError(`Invalid image URL "${rawUrl}".`, "INVALID_IMAGE_URL", 1, { cause: err });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new DecisionError(
      `Unsupported image URL protocol "${parsed.protocol}".`,
      "INVALID_IMAGE_URL",
    );
  }

  const maxBytes = options.maxBytes ?? MAX_IMAGE_BYTES;
  const timeoutMs = options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const fetchImpl = options.fetch ?? fetch;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Image fetch timed out after ${timeoutMs}ms`)), timeoutMs);
  const onParent = () => controller.abort(options.signal?.reason);
  if (options.signal) {
    if (options.signal.aborted) {
      clearTimeout(timer);
      throw new DecisionError("Image fetch aborted.", "ABORTED");
    }
    options.signal.addEventListener("abort", onParent, { once: true });
  }

  try {
    const res = await fetchImpl(parsed.toString(), {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
      headers: {
        "User-Agent": "ash-cli/0.0.0 (+https://github.com/UCYT5040/ASH)",
      },
    });
    if (!res.ok) {
      throw new DecisionError(
        `Failed to fetch image ${parsed.toString()} (HTTP ${res.status}).`,
        "IMAGE_FETCH_ERROR",
      );
    }

    const contentLengthHeader = res.headers.get("content-length");
    if (contentLengthHeader) {
      const contentLength = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        throw new DecisionError(
          `Image exceeds maximum size (${contentLength} > ${maxBytes} bytes).`,
          "IMAGE_TOO_LARGE",
        );
      }
    }

    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength === 0) {
      throw new DecisionError(`Image at ${parsed.toString()} is empty.`, "IMAGE_INVALID");
    }
    if (bytes.byteLength > maxBytes) {
      throw new DecisionError(
        `Image exceeds maximum size (${bytes.byteLength} > ${maxBytes} bytes).`,
        "IMAGE_TOO_LARGE",
      );
    }

    const headerMime = (res.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    const mimeType = headerMime.startsWith("image/") ? headerMime : sniffImageMime(bytes);
    if (!mimeType) {
      throw new DecisionError(
        `URL ${parsed.toString()} did not return an image (content-type: "${headerMime || "unknown"}").`,
        "IMAGE_INVALID",
      );
    }

    return { data: bytes, mimeType };
  } catch (err) {
    if (err instanceof DecisionError) throw err;
    throw new DecisionError(
      `Failed to fetch image ${parsed.toString()}: ${err instanceof Error ? err.message : String(err)}`,
      "IMAGE_FETCH_ERROR",
      1,
      { cause: err },
    );
  } finally {
    clearTimeout(timer);
    if (options.signal) {
      options.signal.removeEventListener("abort", onParent);
    }
  }
}

export async function normalizeImageForJev(
  image: Pick<FetchedImage, "data">,
): Promise<NormalizedJevImage> {
  // Decode first frame only (still images only) and apply EXIF rotation to the pixels.
  let base = sharp(image.data, { animated: false, pages: 1 }).rotate();
  const meta = await base.metadata();
  if (!meta.width || !meta.height) {
    throw new DecisionError("Could not read image dimensions.", "IMAGE_INVALID");
  }

  const swap = meta.orientation !== undefined && meta.orientation >= 5 && meta.orientation <= 8;
  let width = swap ? meta.height : meta.width;
  let height = swap ? meta.width : meta.height;

  const maxSide = Math.max(width, height);
  if (maxSide > JEV_MAX_IMAGE_DIM) {
    const scale = JEV_MAX_IMAGE_DIM / maxSide;
    width = Math.max(1, Math.round(width * scale));
    height = Math.max(1, Math.round(height * scale));
  }

  const minSide = Math.min(width, height);
  let padTop = 0;
  let padBottom = 0;
  let padLeft = 0;
  let padRight = 0;

  if (minSide < JEV_MIN_IMAGE_DIM) {
    const upScale = JEV_MIN_IMAGE_DIM / minSide;
    const scaledMax = Math.round(Math.max(width, height) * upScale);
    if (scaledMax <= JEV_MAX_IMAGE_DIM) {
      width = Math.max(JEV_MIN_IMAGE_DIM, Math.round(width * upScale));
      height = Math.max(JEV_MIN_IMAGE_DIM, Math.round(height * upScale));
      // Keep the longer side strictly <= JEV_MAX_IMAGE_DIM after rounding.
      width = Math.min(width, JEV_MAX_IMAGE_DIM);
      height = Math.min(height, JEV_MAX_IMAGE_DIM);
    } else {
      // Extreme aspect ratio: keep within JEV_MAX_IMAGE_DIM and pad the short side to JEV_MIN_IMAGE_DIM.
      if (width < JEV_MIN_IMAGE_DIM) {
        const missing = JEV_MIN_IMAGE_DIM - width;
        padLeft = Math.floor(missing / 2);
        padRight = missing - padLeft;
      }
      if (height < JEV_MIN_IMAGE_DIM) {
        const missing = JEV_MIN_IMAGE_DIM - height;
        padTop = Math.floor(missing / 2);
        padBottom = missing - padTop;
      }
    }
  }

  base = base.resize({
    width,
    height,
    fit: "fill",
    withoutEnlargement: false,
  });

  if (padTop || padBottom || padLeft || padRight) {
    base = base.extend({
      top: padTop,
      bottom: padBottom,
      left: padLeft,
      right: padRight,
      background: { r: 255, g: 255, b: 255, alpha: 1 },
    });
  }

  const png = await base.clone().png().toBuffer({ resolveWithObject: true });
  if (png.data.byteLength <= MAX_IMAGE_BYTES) {
    return {
      data: new Uint8Array(png.data),
      format: "png",
      width: png.info.width,
      height: png.info.height,
    };
  }

  const jpeg = await base
    .clone()
    .flatten({ background: { r: 255, g: 255, b: 255 } })
    .jpeg({ quality: 90, progressive: false })
    .toBuffer({ resolveWithObject: true });

  if (jpeg.data.byteLength > MAX_IMAGE_BYTES) {
    throw new DecisionError(
      `Normalized image still exceeds Jev 16 MiB limit (${jpeg.data.byteLength} bytes).`,
      "IMAGE_TOO_LARGE",
    );
  }

  return {
    data: new Uint8Array(jpeg.data),
    format: "jpeg",
    width: jpeg.info.width,
    height: jpeg.info.height,
  };
}
