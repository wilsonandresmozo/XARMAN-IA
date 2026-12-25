import fs from "node:fs";
import path from "node:path";
import type { Store } from "./state";

/**
 * Modo bajo (Bass Boost) mediante Equalizer APO.
 * El preset vive en el archivo incluido `xarman_bass.txt` dentro de la carpeta
 * de configuración de Equalizer APO; activar/desactivar solo reescribe ese archivo.
 */

export interface BassBoostStatus {
  installed: boolean;
  available: boolean;
  enabled: boolean;
  config_dir: string | null;
}

const BASS_ON = `Preamp: -5.0 dB
Filter 1: ON LS Fc 90 Hz Gain 8.0 dB
Filter 2: ON PK Fc 55 Hz Gain 2.5 dB Q 1.00
Filter 3: ON PK Fc 200 Hz Gain -2.0 dB Q 1.10
`;

const BASS_OFF = `Preamp: 0 dB
`;

export function equalizerApoConfigDir(): string | null {
  const override = String(process.env.XARMAN_EQAPO_CONFIG_DIR ?? "").trim();
  if (override) {
    try {
      if (fs.existsSync(override) && fs.statSync(override).isDirectory()) return override;
    } catch {
      /* ignorar */
    }
    return null;
  }
  const programFiles = process.env.ProgramFiles || "C:\\Program Files";
  const dir = path.join(programFiles, "EqualizerAPO", "config");
  try {
    return fs.existsSync(dir) && fs.statSync(dir).isDirectory() ? dir : null;
  } catch {
    return null;
  }
}

function stateFile(store: Store): string {
  return path.join(store.dataDir, "audio-fx.json");
}

function readEnabled(store: Store): boolean {
  try {
    const data = JSON.parse(fs.readFileSync(stateFile(store), "utf8")) as { bass?: boolean };
    return data?.bass === true;
  } catch {
    return false;
  }
}

function writeEnabled(store: Store, enabled: boolean): void {
  try {
    fs.writeFileSync(stateFile(store), JSON.stringify({ bass: enabled }, null, 2), "utf8");
  } catch {
    /* el preset ya se escribió; se reintenta en el próximo cambio */
  }
}

function configLooksPrepared(dir: string): boolean {
  try {
    const bass = path.join(dir, "xarman_bass.txt");
    const main = path.join(dir, "config.txt");
    if (!fs.existsSync(bass) || !fs.existsSync(main)) return false;
    const mainText = fs.readFileSync(main, "utf8");
    return /include\s*:\s*xarman_bass\.txt/i.test(mainText);
  } catch {
    return false;
  }
}

export function bassBoostStatus(store: Store): BassBoostStatus {
  const dir = equalizerApoConfigDir();
  const installed = Boolean(dir && configLooksPrepared(dir));
  const enabled = installed && readEnabled(store);
  return {
    installed,
    available: installed,
    enabled,
    config_dir: dir,
  };
}

export function setBassBoost(store: Store, enabled: boolean): BassBoostStatus {
  const dir = equalizerApoConfigDir();
  if (!dir) {
    throw new Error(
      "Equalizer APO no está instalado. Instálalo y vuelve a intentarlo para activar el modo bajo.",
    );
  }
  const bassFile = path.join(dir, "xarman_bass.txt");
  const mainFile = path.join(dir, "config.txt");
  try {
    if (!fs.existsSync(path.join(dir, "config.original-xarman.txt")) && fs.existsSync(mainFile)) {
      try {
        fs.copyFileSync(mainFile, path.join(dir, "config.original-xarman.txt"));
      } catch {
        /* sin copia de respaldo */
      }
    }
    fs.writeFileSync(bassFile, enabled ? BASS_ON : BASS_OFF, "utf8");
    if (!configLooksPrepared(dir)) {
      fs.writeFileSync(mainFile, "Include: xarman_bass.txt\n", "utf8");
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`No se pudo escribir la configuración de Equalizer APO: ${message}`);
  }
  writeEnabled(store, enabled);
  return bassBoostStatus(store);
}

export function toggleBassBoost(store: Store): BassBoostStatus {
  return setBassBoost(store, !readEnabled(store));
}
