import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { PublicError } from "./errors.js";
import { isPathInside } from "./paths.js";

const IMAGE_TYPES = {
  "image/png": {
    extension: ".png",
    matches: (bytes) => bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  },
  "image/jpeg": {
    extension: ".jpg",
    matches: (bytes) => bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff,
  },
  "image/webp": {
    extension: ".webp",
    matches: (bytes) =>
      bytes.length >= 12 &&
      bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
      bytes.subarray(8, 12).toString("ascii") === "WEBP",
  },
};

function decodeBase64(value, maxBytes) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(value)
  ) {
    throw new PublicError(422, "UPLOAD_DATA_INVALID", "Image data must be valid base64");
  }
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  const estimatedBytes = (value.length / 4) * 3 - padding;
  if (estimatedBytes > maxBytes) {
    throw new PublicError(413, "UPLOAD_TOO_LARGE", "Image exceeds the configured upload limit");
  }
  const bytes = Buffer.from(value, "base64");
  if (bytes.length > maxBytes) {
    throw new PublicError(413, "UPLOAD_TOO_LARGE", "Image exceeds the configured upload limit");
  }
  return bytes;
}

function displayName(value, extension) {
  const fallback = `image${extension}`;
  if (typeof value !== "string") return fallback;
  const name = path.basename(value).replace(/[\u0000-\u001f<>:"/\\|?*]/g, "_").slice(0, 120);
  return name || fallback;
}

export async function saveImageUpload(upload, config) {
  if (typeof upload !== "object" || upload === null || Array.isArray(upload)) {
    throw new PublicError(422, "VALIDATION_ERROR", "Upload payload must be an object");
  }
  const type = IMAGE_TYPES[upload.mimeType];
  if (!type) {
    throw new PublicError(415, "UPLOAD_TYPE_NOT_ALLOWED", "Only PNG, JPEG, and WebP images are supported");
  }

  const bytes = decodeBase64(upload.dataBase64, config.maxUploadBytes);
  if (!type.matches(bytes)) {
    throw new PublicError(422, "UPLOAD_SIGNATURE_INVALID", "Image content does not match its declared MIME type");
  }

  await fs.mkdir(config.uploadDirectory, { recursive: true });
  const [realWorkspace, realUploadDirectory] = await Promise.all([
    fs.realpath(config.workspace),
    fs.realpath(config.uploadDirectory),
  ]);
  if (!isPathInside(realWorkspace, realUploadDirectory)) {
    throw new PublicError(500, "UPLOAD_DIRECTORY_UNSAFE", "Upload directory resolves outside the workspace");
  }

  const destination = path.join(realUploadDirectory, `${randomUUID()}${type.extension}`);
  await fs.writeFile(destination, bytes, { flag: "wx", mode: 0o600 });
  return {
    name: displayName(upload.filename, type.extension),
    path: destination,
    mimeType: upload.mimeType,
    size: bytes.length,
  };
}
