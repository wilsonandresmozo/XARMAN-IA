import fs from "node:fs";
import path from "node:path";

/** Comprueba que una carpeta sea el proyecto XARMAN (por su package.json). */
export function isXarmanProject(dir: string): boolean {
  try {
    const raw = fs.readFileSync(path.join(dir, "package.json"), "utf8");
    const pkg = JSON.parse(raw) as { name?: string };
    return String(pkg?.name ?? "").trim().toLowerCase() === "xarman";
  } catch {
    return false;
  }
}

/**
 * Carpeta raíz del código fuente de XARMAN.
 * En ejecución normal el bundle vive en <raíz>/server-dist/index.cjs.
 */
export function xarmanProjectRoot(): string {
  const override = String(process.env.XARMAN_PROJECT_ROOT ?? "").trim();
  if (override && isXarmanProject(override)) return path.resolve(override);
  return path.resolve(__dirname, "..");
}
