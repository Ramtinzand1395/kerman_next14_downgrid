import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

export function loadApplication(mocks) {
  const modules = new Map();
  function load(path) {
    const absolute = resolve(path);
    const filename = [absolute + ".ts", resolve(absolute, "index.ts")].find((candidate) => existsSync(candidate));
    assert.ok(filename, path);
    if (modules.has(filename)) return modules.get(filename).exports;
    const module = { exports: {} };
    modules.set(filename, module);
    const code = ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText;
    new Function("require", "module", "exports", code)((name) => {
      if (Object.hasOwn(mocks, name)) return mocks[name];
      if (name.includes("nextauth]/options")) return { authOptions: {} };
      if (name.startsWith("@/")) return load(name.slice(2));
      if (name.startsWith(".")) return load(resolve(dirname(filename), name.replace(/\.ts$/, "")));
      return createRequire(pathToFileURL(filename))(name);
    }, module, module.exports);
    return module.exports;
  }
  return load;
}
