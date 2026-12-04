#!/usr/bin/env node
/**
 * Publish preflight.
 *
 * A missing or expired npm token surfaces as `E404 Not found` on publish, because npm answers
 * 404 for an unauthorised scoped publish instead of 401. lerna then reports the bogus
 * `errno "undefined" is not a valid exit code`. By the time that happens lerna has already
 * bumped versions and created a git tag, so every failed attempt burns a release tag.
 *
 * This runs BEFORE `lerna publish` and stops it, so a broken token cannot create a tag.
 */
const {execSync} = require("child_process");

function run(command) {
  return execSync(command, {encoding: "utf8", stdio: ["ignore", "pipe", "pipe"]}).trim();
}

function fail(lines) {
  console.error("");
  for (const line of lines) {
    console.error(line);
  }
  console.error("");
  process.exit(1);
}

let user;
try {
  user = run("npm whoami");
} catch (error) {
  const detail = `${error.stdout || ""}${error.stderr || ""}`.trim();
  fail([
    "publish preflight failed: npm is not authenticated.",
    "",
    "The registry rejected the configured token:",
    ...detail.split("\n").filter(Boolean).map(line => `  ${line}`),
    "",
    "A failed publish looks like 'E404 Not found' on the first package, because npm masks",
    "an unauthorised scoped publish behind a 404. Publishing now would bump versions and",
    "create a git tag without publishing anything.",
    "",
    "Fix the token first, then re-run:",
    "  npm login",
    "  npm whoami          # must print your username",
    "  npm run publish:pending"
  ]);
}

const registry = run("npm config get registry");

console.log(`publish preflight ok: authenticated as ${user} -> ${registry}`);
