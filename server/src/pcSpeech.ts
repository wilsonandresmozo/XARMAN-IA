import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Store } from "./state";
import { synthesizeSpeech } from "./voice";

/**
 * Voz de XARMAN en los altavoces del PC para órdenes enviadas desde el celular.
 * Se sintetiza con la voz configurada y se reproduce con MCI de Windows en un
 * proceso oculto (funciona aunque la ventana de XARMAN esté minimizada o en
 * segundo plano y sin depender del permiso de autoplay del navegador).
 */

export function cleanTextForSpeech(text: string): string {
  return String(text ?? "")
    .replace(/```[\s\S]*?```/g, " bloque de código omitido. ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/[*_#>~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const PLAYER_SCRIPT = `$ErrorActionPreference = 'Stop'
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class XarmanPcVoice {
  [DllImport("winmm.dll", CharSet = CharSet.Unicode)]
  public static extern int mciSendString(string cmd, StringBuilder ret, int retLen, IntPtr hwnd);
  public static string Send(string cmd) {
    StringBuilder sb = new StringBuilder(256);
    int rc = mciSendString(cmd, sb, 256, IntPtr.Zero);
    if (rc != 0) throw new Exception("MCI error " + rc + " en " + cmd);
    return sb.ToString();
  }
}
"@
$path = $env:XARMAN_SPEAK_FILE
$type = $env:XARMAN_SPEAK_TYPE
if (-not $path -or -not (Test-Path $path)) { exit 2 }
[void][XarmanPcVoice]::Send("open \`"$path\`" type $type alias xspeaks")
[void][XarmanPcVoice]::Send("play xspeaks wait")
[void][XarmanPcVoice]::Send("close xspeaks")
`;

let generation = 0;
let activeChild: ChildProcess | null = null;
let activeFile: string | null = null;

function unlinkQuiet(file: string | null): void {
  if (!file) return;
  try {
    fs.unlinkSync(file);
  } catch {
    /* el reproductor aún puede tener el archivo abierto */
  }
}

function playerScriptPath(): string {
  const script = path.join(os.tmpdir(), "xarman-pc-voice-player.ps1");
  try {
    const current = fs.existsSync(script) ? fs.readFileSync(script, "utf8") : "";
    if (current !== PLAYER_SCRIPT) fs.writeFileSync(script, PLAYER_SCRIPT, "utf8");
  } catch {
    /* se intentará de nuevo en la próxima reproducción */
  }
  return script;
}

/** Detiene cualquier voz remota en curso en los altavoces del PC. */
export function stopPcSpeech(): void {
  generation++;
  const child = activeChild;
  const file = activeFile;
  activeChild = null;
  activeFile = null;
  if (child) {
    try {
      child.kill();
    } catch {
      /* ignorar */
    }
  }
  if (file) {
    const timer = setTimeout(() => unlinkQuiet(file), 400);
    timer.unref?.();
  }
}

/**
 * Sintetiza y reproduce texto en los altavoces del PC. Si llega una orden nueva
 * mientras habla, corta la voz anterior y reproduce la nueva. Devuelve true si
 * llegó a reproducir (o si se completó en modo de prueba).
 */
export async function speakOnPc(
  store: Store,
  rawText: string,
  voiceOverride?: string,
): Promise<boolean> {
  const text = cleanTextForSpeech(rawText).slice(0, 4000);
  if (!text) return false;

  const myGen = ++generation;
  // Cortar la voz anterior antes de sintetizar la nueva.
  const oldChild = activeChild;
  const oldFile = activeFile;
  activeChild = null;
  activeFile = null;
  if (oldChild) {
    try {
      oldChild.kill();
    } catch {
      /* ignorar */
    }
  }
  if (oldFile) {
    const timer = setTimeout(() => unlinkQuiet(oldFile), 400);
    timer.unref?.();
  }

  let speech: Awaited<ReturnType<typeof synthesizeSpeech>>;
  try {
    speech = await synthesizeSpeech(store, text, voiceOverride);
  } catch {
    return false;
  }
  if (myGen !== generation) return false;

  let bytes: Buffer;
  try {
    bytes = Buffer.from(speech.audio_base64, "base64");
  } catch {
    return false;
  }
  if (bytes.length === 0) return false;

  if (process.env.XARMAN_PC_VOICE_DRY_RUN === "1") {
    // Modo de pruebas automatizadas: no reproducir audio real en el PC.
    await new Promise<void>((resolve) => setTimeout(resolve, 40));
    return true;
  }

  const isWav = /wav/i.test(speech.mime);
  const file = path.join(
    os.tmpdir(),
    `xarman-pcvoice-${randomUUID()}.${isWav ? "wav" : "mp3"}`,
  );
  try {
    fs.writeFileSync(file, bytes);
  } catch {
    return false;
  }
  const script = playerScriptPath();
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (activeChild === child) {
        activeChild = null;
        activeFile = null;
      }
      // Dar margen a que el proceso suelte el archivo antes de borrarlo.
      setTimeout(() => unlinkQuiet(file), 250).unref?.();
      resolve(ok);
    };
    let child: ChildProcess;
    try {
      child = spawn(
        "powershell",
        [
          "-NoProfile",
          "-NonInteractive",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          script,
        ],
        {
          windowsHide: true,
          stdio: "ignore",
          env: {
            ...process.env,
            XARMAN_SPEAK_FILE: file,
            XARMAN_SPEAK_TYPE: isWav ? "waveaudio" : "mpegvideo",
          },
        },
      );
    } catch {
      unlinkQuiet(file);
      resolve(false);
      return;
    }
    activeChild = child;
    activeFile = file;
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignorar */
      }
      finish(false);
    }, 120_000);
    timer.unref?.();
    child.on("error", () => finish(false));
    child.on("close", (code) => finish(code === 0));
  });
}

process.once("exit", () => stopPcSpeech());
