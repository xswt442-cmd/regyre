import assert from "node:assert/strict";
import test from "node:test";
import { scanText } from "./scan-secrets.mjs";

test("detects 64-char hex gateway secrets and 32-char hex DB passwords", () => {
  const hex64 = "4f8c2a91e07b3d6519c8a4f20b7e51d3a6c9482e7f1b0d53c8a29e4f16b703d5";
  const hex32 = "a94f2d8c10e7b36541d8c2a0f9b3e671";

  const gwFindings = scanText(`REGYRE_GATEWAY_SECRET=${hex64}`);
  assert.equal(gwFindings.length, 1);
  assert.equal(gwFindings[0].rule, "credential assignment");

  const dbFindings = scanText(`postgres://regyre:${hex32}@127.0.0.1:5432/regyre`);
  assert.equal(dbFindings.length, 1);
  assert.equal(dbFindings[0].rule, "database URL password");
});

test("detects a real secret appearing after a placeholder on the same line", () => {
  const hex64 = "7b3e91c4a05d82f64e19b30c7a5d2f819e4b60c2d8a3f571e094b2d6c3a8f105";
  const findings = scanText(`password="example" api_key="${hex64}"`);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].rule, "credential assignment");
});

test("ignores synthetic repeating hex and placeholders", () => {
  assert.deepEqual(
    scanText(`REGYRE_GATEWAY_SECRET=0101010101010101010101010101010101010101010101010101010101010101`),
    [],
  );
  assert.deepEqual(
    scanText(`REGYRE_OWNER_PASSWORD=replace-with-a-random-password`),
    [],
  );
  assert.deepEqual(
    scanText(`{"GATEWAY_SECRET": "<placeholder>", "password": "example-password-123456"}`),
    [],
  );
});

test("detects quoted JSON keys, single-quoted keys, and unquoted secrets with symbols", () => {
  const hex64 = "4f8c2a91e07b3d6519c8a4f20b7e51d3a6c9482e7f1b0d53c8a29e4f16b703d5";
  const symbolPassword = "K7!mQ2@xR9#pL4$zV8^nW1";

  const jsonSecret = scanText(`{"GATEWAY_SECRET": "${hex64}"}`);
  assert.equal(jsonSecret.length, 1);
  assert.equal(jsonSecret[0].rule, "credential assignment");

  const jsonPassword = scanText(`{"password": "${symbolPassword}"}`);
  assert.equal(jsonPassword.length, 1);
  assert.equal(jsonPassword[0].rule, "credential assignment");

  const singleQuoted = scanText(`{'api_key': '${hex64}'}`);
  assert.equal(singleQuoted.length, 1);
  assert.equal(singleQuoted[0].rule, "credential assignment");

  const unquoted = scanText(`REGYRE_OWNER_PASSWORD=${symbolPassword}`);
  assert.equal(unquoted.length, 1);
  assert.equal(unquoted[0].rule, "credential assignment");
});
