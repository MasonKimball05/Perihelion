import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileSize } from "./files.js";

const dir = mkdtempSync(join(tmpdir(), "bench-"));
const make = (n) => { const p = join(dir, `f${n}`); writeFileSync(p, Buffer.alloc(n)); return p; };

test("bytes", () => assert.equal(fileSize(make(500)), "500 B"));
test("KB", () => assert.equal(fileSize(make(1536)), "1.5 KB"));
test("MB", () => assert.equal(fileSize(make(3 * 1024 * 1024)), "3.0 MB"));
