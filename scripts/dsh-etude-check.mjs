#!/usr/bin/env node
// Checks whether dsh-etude (the agent tool that runs the Etude CLI, github.com/23492/dsh-etude) can move to an Etude
// release, before anyone does that by hand. dsh-etude has no CI of its own; this runs in etude-cloudflare's.
//  1. Builds dsh-etude's runtime manifest for the new tag with its own scripts/manifest-from-tag.mjs and installs it
//     with its own ensureRuntime (Node + Etude source + the npm packages it pins) into a scratch data dir. That also
//     runs `etude commands`, so a package or file the CLI needs at load shows up here.
//  2. Import scan of the installed runtime from src/cli/main.ts: every relative file and package the CLI imports,
//     eagerly (static imports) or lazily (import("...")), must be there. Lazily imported ones that are missing are
//     compared with the pinned version: only new ones are reported (unpdf and the like are left out on purpose).
//  3. Commands: the new release's `etude commands` against the pinned one's, and every new command through
//     dsh-etude's policy (lib/policy.js). A new command the policy lets through is listed for review: the policy
//     allows what it doesn't deny, so a new irreversible or outward-facing command would otherwise slip in.
// Writes a Markdown report. Exit 1 when the runtime doesn't install or run, an eager import is missing, or a new
// command needs review; exit 0 otherwise.
// Usage: node scripts/dsh-etude-check.mjs <dsh-etude checkout> <etude tag vX.Y.Z> <report.md>
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [dshArg, tag, reportPath] = process.argv.slice(2);
if (!dshArg || !/^v\d+\.\d+\.\d+$/.test(tag || "") || !reportPath) {
  console.error("usage: dsh-etude-check.mjs <dsh-etude checkout> <etude tag vX.Y.Z> <report.md>");
  process.exit(2);
}
const dsh = resolve(dshArg);
const scratch = mkdtempSync(join(tmpdir(), "dsh-etude-check-"));
const lines = [`## dsh-etude on Etude ${tag}`, ""];
let failed = false;
const say = (s) => {
  lines.push(s);
  console.log(s);
};
const problem = (s) => {
  failed = true;
  say(`- **problem:** ${s}`);
};

const { ensureRuntime, runtimePaths } = await import(pathToFileURL(join(dsh, "lib/runtime.js")).href);
const { indexCatalog, checkInvocation } = await import(pathToFileURL(join(dsh, "lib/policy.js")).href);
const { MANIFEST: pinned } = await import(pathToFileURL(join(dsh, "lib/manifest.js")).href);

// The manifest for the new tag, made by dsh-etude's own script in a copy (it writes lib/manifest.js).
let manifest = pinned;
if (pinned.etude.tag !== tag) {
  const copy = join(scratch, "dsh-etude");
  cpSync(dsh, copy, { recursive: true, filter: (p) => !p.includes(`${"/"}.git`) && !p.includes("node_modules") });
  try {
    execFileSync(process.execPath, [join(copy, "scripts/manifest-from-tag.mjs"), tag, `v${pinned.node.version}`], { stdio: "inherit" });
    ({ MANIFEST: manifest } = await import(pathToFileURL(join(copy, "lib/manifest.js")).href));
  } catch (e) {
    problem(`scripts/manifest-from-tag.mjs failed for ${tag}: ${e.message}`);
  }
}
say(`dsh-etude pins Etude ${pinned.etude.tag}; checking ${tag}.`);
say("");

const quiet = { info: () => {}, warn: console.warn, error: console.error };
const dataDir = join(scratch, "data");
// { etudeRoot, catalog }, catalog null when the install worked but `etude commands` didn't (the import scan below
// then says why), or null when nothing was installed.
async function install(m, label) {
  try {
    return await ensureRuntime({ dataDir, manifest: m, log: quiet });
  } catch (e) {
    problem(`ensureRuntime on ${label} failed: ${String(e.stderr || e.message).trim().split("\n").filter((l) => /error/i.test(l)).slice(0, 3).join(" / ") || e.message}`);
    const { etudeRoot, ready } = runtimePaths(dataDir, m);
    return existsSync(ready) ? { etudeRoot, catalog: null } : null;
  }
}
const now = !failed ? await install(manifest, tag) : null;
const before = manifest === pinned ? now : await install(pinned, `the pinned ${pinned.etude.tag}`);
if (now?.catalog) say(`- ensureRuntime installed ${tag} and \`etude commands\` ran (${now.catalog.commands?.length ?? "?"} commands).`);

// ---------- import scan ----------
const builtins = new Set(builtinModules);
const pkgName = (spec) => (spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0]);
function scan(root) {
  const missingFiles = new Map(); // file -> { from, lazy }
  const missingPkgs = new Map(); // pkg -> { from, lazy }
  const seen = new Map(); // file -> lazy
  const queue = [[join(root, "src/cli/main.ts"), false, "(entry)"]];
  while (queue.length) {
    const [file, lazy, from] = queue.shift();
    if (seen.has(file) && (lazy || !seen.get(file))) continue;
    seen.set(file, lazy);
    if (!existsSync(file)) {
      const key = file.slice(root.length + 1);
      if (!missingFiles.has(key) || !lazy) missingFiles.set(key, { from, lazy });
      continue;
    }
    if (!/\.(m?[jt]sx?|cjs)$/.test(file)) continue;
    // Line based, as Etude writes them: static imports and re-exports start a line (a multi-line one ends with a line
    // `} from "x"`); type-only ones are left out. Dynamic imports are import("x") with a literal.
    const specs = [];
    let typeOnly = false;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      const t = line.trim();
      if (/^(import|export)\s+type\s+\{[^}]*$/.test(t)) typeOnly = true;
      let m = t.match(/^(?:import|export)\s(?!type\s).*?\sfrom\s*["']([^"']+)["'];?$/) || t.match(/^import\s*["']([^"']+)["'];?$/);
      if (m) specs.push([m[1], false]);
      else if ((m = t.match(/^\}\s*from\s*["']([^"']+)["'];?$/))) {
        if (!typeOnly) specs.push([m[1], false]);
        typeOnly = false;
      }
      for (const d of t.matchAll(/\bimport\(\s*["']([^"'$]+)["']\s*\)/g)) specs.push([d[1], true]);
    }
    const rel = file.slice(root.length + 1);
    for (const [spec, dyn] of specs) {
      const isLazy = lazy || dyn;
      if (spec.includes("${")) continue;
      if (spec.startsWith(".")) {
        queue.push([resolve(dirname(file), spec.replace(/\?.*$/, "")), isLazy, rel]);
      } else if (!spec.startsWith("node:") && !builtins.has(spec) && !spec.startsWith("bun:")) {
        const name = pkgName(spec);
        if (!existsSync(join(root, "node_modules", name, "package.json"))) {
          if (!missingPkgs.has(name) || !isLazy) missingPkgs.set(name, { from: rel, lazy: isLazy });
        }
      }
    }
  }
  return { missingFiles, missingPkgs, files: seen.size };
}
if (now) {
  const a = scan(now.etudeRoot);
  const b = before ? scan(before.etudeRoot) : { missingFiles: new Map(), missingPkgs: new Map() };
  say(`- Import scan from src/cli/main.ts: ${a.files} files.`);
  for (const [kind, mapNow, mapBefore] of [["file", a.missingFiles, b.missingFiles], ["package", a.missingPkgs, b.missingPkgs]]) {
    for (const [name, { from, lazy }] of mapNow) {
      if (!lazy) problem(`${kind} \`${name}\` is imported at load (from ${from}) but is not in the installed runtime; add it to dsh-etude (lib/runtime.js ETUDE_PARTS or scripts/manifest-from-tag.mjs ROOTS).`);
      else if (!mapBefore.has(name)) say(`- note: ${kind} \`${name}\` is new in ${tag} and imported lazily (from ${from}) but not installed: the commands that load it would fail under dsh-etude. Check whether the policy denies them.`);
    }
  }
}

// ---------- commands against the policy ----------
if (now?.catalog && before?.catalog) {
  const names = (c) => new Set((c.commands || []).map((x) => x.name));
  const was = names(before.catalog);
  const is = names(now.catalog);
  const added = [...is].filter((n) => !was.has(n)).sort();
  const removed = [...was].filter((n) => !is.has(n)).sort();
  const index = indexCatalog(now.catalog);
  const work = join(scratch, "cwd");
  say(`- Commands: ${added.length} new, ${removed.length} removed since ${pinned.etude.tag}.`);
  const allowed = [];
  for (const name of added) {
    const spec = index.commands.get(name);
    const flags = [spec?.writes ? "writes" : "reads", spec?.confirm ? "asks --yes" : null].filter(Boolean).join(", ");
    try {
      checkInvocation(index, name.split(" "), { cwd: work, dataDir });
      allowed.push(`  - \`etude ${name}\` (${flags})`);
    } catch (e) {
      if (e.code === "denied") say(`- new command \`etude ${name}\` (${flags}): denied by the policy.`);
      else problem(`new command \`etude ${name}\`: the policy check threw ${e.message}`);
    }
  }
  if (allowed.length) {
    problem(`${allowed.length} new command(s) pass dsh-etude's policy, which allows what it doesn't deny. Look at each; deny in lib/policy.js what is irreversible or reaches outside the collection, then pin dsh-etude to this release:`);
    allowed.forEach(say);
  }
  for (const name of removed) say(`- removed command \`etude ${name}\`: check lib/policy.js and the skill for mentions.`);
}

say("");
say(failed ? "Result: dsh-etude needs work before it can pin this release." : `Result: dsh-etude can pin ${tag} (regenerate lib/manifest.js with scripts/manifest-from-tag.mjs).`);
writeFileSync(reportPath, lines.join("\n") + "\n");
rmSync(scratch, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
