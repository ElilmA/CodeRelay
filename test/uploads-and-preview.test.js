import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import { PublicError } from "../src/server/errors.js";
import { parsePreviewPort, previewUrls } from "../src/server/preview-proxy.js";
import { saveImageUpload } from "../src/server/uploads.js";

async function temporaryWorkspace(t) {
  const directory = await fs.mkdtemp(path.join(process.cwd(), ".coderelay-test-"));
  t.after(async () => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}

test("saves a validated PNG under the workspace upload directory", async (t) => {
  const workspace = await temporaryWorkspace(t);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("image")]);
  const result = await saveImageUpload(
    {
      filename: "../../screen.png",
      mimeType: "image/png",
      dataBase64: png.toString("base64"),
    },
    {
      workspace,
      uploadDirectory: path.join(workspace, ".coderelay", "uploads"),
      maxUploadBytes: 1024,
    },
  );

  assert.equal(result.mimeType, "image/png");
  assert.equal(result.path.startsWith(path.join(workspace, ".coderelay", "uploads")), true);
  assert.equal(path.extname(result.path), ".png");
  assert.deepEqual(await fs.readFile(result.path), png);
});

test("rejects MIME mismatch and oversized image uploads", async (t) => {
  const workspace = await temporaryWorkspace(t);
  const config = {
    workspace,
    uploadDirectory: path.join(workspace, ".coderelay", "uploads"),
    maxUploadBytes: 10,
  };

  await assert.rejects(
    () =>
      saveImageUpload(
        {
          filename: "fake.png",
          mimeType: "image/png",
          dataBase64: Buffer.from("not a png").toString("base64"),
        },
        config,
      ),
    (error) => error instanceof PublicError && error.code === "UPLOAD_SIGNATURE_INVALID",
  );

  const validButLarge = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(20),
  ]);
  await assert.rejects(
    () =>
      saveImageUpload(
        {
          filename: "large.png",
          mimeType: "image/png",
          dataBase64: validButLarge.toString("base64"),
        },
        config,
      ),
    (error) => error instanceof PublicError && error.code === "UPLOAD_TOO_LARGE",
  );
});

test("parses only exact allowlisted preview subdomains", () => {
  const ports = new Set([3000, 5173]);
  assert.equal(parsePreviewPort("p5173.preview.example.com", "preview.example.com", ports), 5173);
  assert.equal(parsePreviewPort("p3000.preview.example.com:443", "preview.example.com", ports), 3000);
  assert.equal(parsePreviewPort("p22.preview.example.com", "preview.example.com", ports), null);
  assert.equal(parsePreviewPort("p5173.evil.preview.example.com", "preview.example.com", ports), null);
  assert.equal(parsePreviewPort("preview.example.com", "preview.example.com", ports), null);
});

test("builds deterministic HTTPS preview URLs", () => {
  assert.deepEqual(previewUrls("preview.example.com", new Set([5173, 3000])), [
    { port: 3000, url: "https://p3000.preview.example.com" },
    { port: 5173, url: "https://p5173.preview.example.com" },
  ]);
  assert.deepEqual(previewUrls(null, new Set([3000])), []);
});

