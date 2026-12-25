import fs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createSocket, type Socket as DgramSocket } from "node:dgram";
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import forge from "node-forge";
import QRCode from "qrcode";
import { cancelCurrentRun } from "./agent";
import { bassBoostStatus, setBassBoost, toggleBassBoost } from "./audioFx";
import { extractDirectSay, JORGE_VOICE } from "./directSay";
import { addSseClient, broadcast, removeSseClient } from "./events";
import {
  GUARDIAN_PAUSE_MS,
  authorizeGuardian,
  guardianAlarmActive,
  isGuardianPausePhrase,
  isGuardianResumePhrase,
  pauseGuardian,
  resumeGuardian,
  syncGuardian,
} from "./guardian";
import { speakOnPc, stopPcSpeech } from "./pcSpeech";
import type { Store } from "./state";
import { transcribeAudio, synthesizeSpeech } from "./voice";
import { mediaAction } from "./desktop";

/**
 * Control remoto desde el celular (misma red local):
 *  - PWA móvil servida en HTTP (respaldo texto/botones) y HTTPS con CA local propia
 *    (micrófono del navegador, PWA instalable).
 *  - Emparejamiento por código de 6 dígitos (QR) y token por dispositivo.
 *  - Las órdenes se ejecutan en el mismo agente/PC; la voz del celular se transcribe
 *    con el mismo Whisper local y las respuestas pueden escucharse en el celular.
 */

const DIST_DIR = path.resolve(__dirname, "..", "dist");
const REMOTE_HTML = path.join(DIST_DIR, "remote.html");
const FIREWALL_RULE = "XARMAN Remote (LAN)";

export interface RemoteDevicePublic {
  id: string;
  name: string;
  created_at: string;
  last_seen_at: string;
}

interface RemoteDeviceStored extends RemoteDevicePublic {
  token_hash: string;
}

export interface LiveStateSnapshot {
  activity: string;
  awaitingCommand: boolean;
  pendingConfirm: boolean;
  followupActive: boolean;
  handsFree: boolean;
  recording: boolean;
  wakeWord: string;
  updatedAt: number;
}

export interface RemoteHost {
  appVersion: string;
  isBusy(): boolean;
  runExclusive(text: string): Promise<{
    reply: string;
    provider: string;
    model: string;
    steps: number;
    cancelled?: boolean;
    voice?: string;
  }>;
  getLiveState(): LiveStateSnapshot;
  cancelShutdownTimer(): void;
  scheduleIdleShutdown(): void;
}

export interface RemoteInfo {
  enabled: boolean;
  running: boolean;
  http_port: number;
  https_port: number;
  lan_ip: string | null;
  http_url: string | null;
  https_url: string | null;
  setup_url: string | null;
  ca_crt_url: string | null;
  ca_cer_url: string | null;
  pair_code: string;
  pair_expires_at: number;
  qr_data_url: string | null;
  devices: RemoteDevicePublic[];
  errors: { http: string | null; https: string | null; tls: string | null };
}

function remoteHttpPort(): number {
  const raw = Number(process.env.XARMAN_REMOTE_HTTP_PORT || 4766);
  return Number.isFinite(raw) && raw > 0 && raw < 65536 ? Math.round(raw) : 4766;
}

function remoteHttpsPort(): number {
  const raw = Number(process.env.XARMAN_REMOTE_HTTPS_PORT || 4767);
  return Number.isFinite(raw) && raw > 0 && raw < 65536 ? Math.round(raw) : 4767;
}

function remoteBindHost(): string {
  return process.env.XARMAN_REMOTE_BIND || "0.0.0.0";
}

function remoteDiscoveryPort(): number {
  const raw = Number(process.env.XARMAN_REMOTE_DISCOVERY_PORT || 4768);
  return Number.isFinite(raw) && raw > 0 && raw < 65536 ? Math.round(raw) : 4768;
}

const DISCOVERY_REQUEST = "XARMAN_DISCOVER_V1";

class RemoteHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------------------
// Red local: detectar la IP de Wi-Fi/Ethernet (sin Tailscale/WARP/virtuales)
// ---------------------------------------------------------------------------

export function lanAddresses(): string[] {
  const ifaces = os.networkInterfaces();
  const candidates: Array<{ address: string; score: number }> = [];
  for (const [name, addrs] of Object.entries(ifaces)) {
    for (const addr of addrs ?? []) {
      if (addr.family !== "IPv4" || addr.internal) continue;
      const low = name.toLowerCase();
      if (/tailscale|cloudflare|warp|loopback|docker|vethernet|vmware|virtualbox|hyper-v|wsl/.test(low)) {
        continue;
      }
      let score = 0;
      if (/^192\.168\./.test(addr.address)) score += 30;
      else if (/^10\./.test(addr.address)) score += 20;
      else if (/^172\.(1[6-9]|2\d|3[01])\./.test(addr.address)) score += 10;
      if (/wi-?fi|wlan|wireless/.test(low)) score += 8;
      else if (/ethernet|eth/.test(low)) score += 5;
      if (score > 0) candidates.push({ address: addr.address, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates.map((c) => c.address);
}

export function primaryLanIp(): string | null {
  return lanAddresses()[0] ?? null;
}

// ---------------------------------------------------------------------------
// Certificados locales (CA propia + certificado del servidor HTTPS)
// ---------------------------------------------------------------------------

interface TlsBundle {
  key: string;
  cert: string;
  caPem: string;
  caDer: Buffer;
}

interface TlsMeta {
  ips: string[];
  generated_at: string;
}

type ForgeCert = ReturnType<typeof forge.pki.createCertificate>;
type ForgeKeyPair = forge.pki.rsa.KeyPair;

function createSerial(): string {
  // Positivo y único (16 bytes).
  return "01" + randomBytes(15).toString("hex");
}

function makeCaCertificate(keys: ForgeKeyPair): ForgeCert {
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = createSerial();
  cert.validity.notBefore = new Date(Date.now() - 24 * 3600 * 1000);
  cert.validity.notAfter = new Date(Date.now() + 10 * 365 * 24 * 3600 * 1000);
  const attrs = [
    { name: "commonName", value: "XARMAN Local CA" },
    { name: "organizationName", value: "XARMAN" },
    { name: "countryName", value: "CO" },
  ];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.setExtensions([
    { name: "basicConstraints", cA: true, critical: true },
    {
      name: "keyUsage",
      keyCertSign: true,
      cRLSign: true,
      digitalSignature: true,
      critical: true,
    },
    { name: "subjectKeyIdentifier" },
  ] as any);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  return cert;
}

function makeServerCertificate(
  keys: ForgeKeyPair,
  caCert: ForgeCert,
  caKey: forge.pki.rsa.PrivateKey,
  ips: string[],
): ForgeCert {
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = createSerial();
  cert.validity.notBefore = new Date(Date.now() - 24 * 3600 * 1000);
  // 365 días: compatible con los límites de validez de Chrome/Android.
  cert.validity.notAfter = new Date(Date.now() + 365 * 24 * 3600 * 1000);
  cert.setSubject([
    { name: "commonName", value: "XARMAN Remote" },
    { name: "organizationName", value: "XARMAN" },
  ]);
  cert.setIssuer(caCert.subject.attributes);
  const altNames: unknown[] = [
    { type: 2, value: "localhost" },
    { type: 2, value: "xarman.local" },
  ];
  for (const ip of ips) altNames.push({ type: 7, ip });
  cert.setExtensions([
    { name: "basicConstraints", cA: false, critical: true },
    {
      name: "keyUsage",
      digitalSignature: true,
      keyEncipherment: true,
      critical: true,
    },
    { name: "extKeyUsage", serverAuth: true },
    { name: "subjectAltName", altNames },
  ] as any);
  cert.sign(caKey, forge.md.sha256.create());
  return cert;
}

function tlsDirFor(store: Store): string {
  return path.join(store.dataDir, "remote-tls");
}

function readTextIfExists(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function loadTlsBundle(store: Store, neededIps: string[]): TlsBundle | null {
  const dir = tlsDirFor(store);
  const caCertPem = readTextIfExists(path.join(dir, "ca-cert.pem"));
  const caKeyPem = readTextIfExists(path.join(dir, "ca-key.pem"));
  const serverCertPem = readTextIfExists(path.join(dir, "server-cert.pem"));
  const serverKeyPem = readTextIfExists(path.join(dir, "server-key.pem"));
  const metaRaw = readTextIfExists(path.join(dir, "server-meta.json"));
  if (!caCertPem || !caKeyPem || !serverCertPem || !serverKeyPem || !metaRaw) return null;
  try {
    const caCert = forge.pki.certificateFromPem(caCertPem);
    const serverCert = forge.pki.certificateFromPem(serverCertPem);
    const meta = JSON.parse(metaRaw) as TlsMeta;
    const caOk = caCert.validity.notAfter.getTime() > Date.now() + 30 * 24 * 3600 * 1000;
    const leafOk = serverCert.validity.notAfter.getTime() > Date.now() + 7 * 24 * 3600 * 1000;
    const ipsOk = neededIps.every((ip) => Array.isArray(meta.ips) && meta.ips.includes(ip));
    if (!caOk || !leafOk || !ipsOk) return null;
    const caDer = Buffer.from(
      forge.asn1.toDer(forge.pki.certificateToAsn1(caCert)).getBytes(),
      "binary",
    );
    return { key: serverKeyPem, cert: serverCertPem, caPem: caCertPem, caDer };
  } catch {
    return null;
  }
}

function getOrCreateTls(store: Store, extraIps: string[]): TlsBundle {
  const neededIps = Array.from(new Set([...extraIps, "127.0.0.1"]));
  const existing = loadTlsBundle(store, neededIps);
  if (existing) return existing;

  const dir = tlsDirFor(store);
  fs.mkdirSync(dir, { recursive: true });
  let caCertPem = readTextIfExists(path.join(dir, "ca-cert.pem"));
  let caKeyPem = readTextIfExists(path.join(dir, "ca-key.pem"));
  let caCert: ForgeCert | null = null;
  let caKey: forge.pki.rsa.PrivateKey | null = null;
  let caReusable = false;
  if (caCertPem && caKeyPem) {
    try {
      caCert = forge.pki.certificateFromPem(caCertPem);
      caKey = forge.pki.privateKeyFromPem(caKeyPem);
      caReusable = caCert.validity.notAfter.getTime() > Date.now() + 30 * 24 * 3600 * 1000;
    } catch {
      caReusable = false;
    }
  }
  if (!caReusable || !caCert || !caKey) {
    // La CA cambia muy rara vez: el celular la instala una sola vez.
    const caKeys = forge.pki.rsa.generateKeyPair(2048);
    caCert = makeCaCertificate(caKeys);
    caKey = caKeys.privateKey;
    caCertPem = forge.pki.certificateToPem(caCert);
    caKeyPem = forge.pki.privateKeyToPem(caKey);
    fs.writeFileSync(path.join(dir, "ca-cert.pem"), caCertPem, "utf8");
    fs.writeFileSync(path.join(dir, "ca-key.pem"), caKeyPem, "utf8");
  }
  const serverKeys = forge.pki.rsa.generateKeyPair(2048);
  const serverCert = makeServerCertificate(serverKeys, caCert, caKey, neededIps);
  const serverCertPem = forge.pki.certificateToPem(serverCert);
  const serverKeyPem = forge.pki.privateKeyToPem(serverKeys.privateKey);
  fs.writeFileSync(path.join(dir, "server-cert.pem"), serverCertPem, "utf8");
  fs.writeFileSync(path.join(dir, "server-key.pem"), serverKeyPem, "utf8");
  const meta: TlsMeta = { ips: neededIps, generated_at: new Date().toISOString() };
  fs.writeFileSync(path.join(dir, "server-meta.json"), JSON.stringify(meta, null, 2), "utf8");
  const caDer = deriveCaDer(caCert);
  return { key: serverKeyPem, cert: serverCertPem, caPem: forge.pki.certificateToPem(caCert), caDer };
}

let cachedCaDer: { pem: string; der: Buffer } | null = null;
function deriveCaDer(caCert: ForgeCert): Buffer {
  const pem = forge.pki.certificateToPem(caCert);
  if (cachedCaDer && cachedCaDer.pem === pem) return cachedCaDer.der;
  const der = Buffer.from(forge.asn1.toDer(forge.pki.certificateToAsn1(caCert)).getBytes(), "binary");
  cachedCaDer = { pem, der };
  return der;
}

function getCaBundle(store: Store): { pem: string; der: Buffer } {
  const dir = tlsDirFor(store);
  const caCertPem = readTextIfExists(path.join(dir, "ca-cert.pem"));
  if (caCertPem) {
    try {
      const caCert = forge.pki.certificateFromPem(caCertPem);
      return { pem: caCertPem, der: deriveCaDer(caCert) };
    } catch {
      /* se regenera abajo */
    }
  }
  const bundle = getOrCreateTls(store, lanAddresses());
  return { pem: bundle.caPem, der: caBundleFromPem(bundle.caPem) };
}

function caBundleFromPem(pem: string): Buffer {
  const cert = forge.pki.certificateFromPem(pem);
  return deriveCaDer(cert);
}

// ---------------------------------------------------------------------------
// Emparejamiento y dispositivos
// ---------------------------------------------------------------------------

const MAX_DEVICES = 8;
const PAIR_CODE_TTL_MS = 30 * 60 * 1000;

let devicesCache: { file: string; devices: RemoteDeviceStored[] } | null = null;
let pairState: { code: string; expiresAt: number } = { code: "", expiresAt: 0 };

function devicesFile(store: Store): string {
  return path.join(store.dataDir, "remote-devices.json");
}

function loadDevices(store: Store): RemoteDeviceStored[] {
  const file = devicesFile(store);
  if (devicesCache && devicesCache.file === file) return devicesCache.devices;
  let devices: RemoteDeviceStored[] = [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { devices?: RemoteDeviceStored[] };
    if (Array.isArray(parsed.devices)) {
      devices = parsed.devices.filter(
        (d) => d && typeof d.id === "string" && typeof d.token_hash === "string",
      );
    }
  } catch {
    /* sin archivo todavía */
  }
  devicesCache = { file, devices };
  return devices;
}

function saveDevices(store: Store, devices: RemoteDeviceStored[]): void {
  const file = devicesFile(store);
  fs.writeFileSync(file, JSON.stringify({ devices }, null, 2), "utf8");
  devicesCache = { file, devices };
}

function publicDevice(d: RemoteDeviceStored): RemoteDevicePublic {
  return { id: d.id, name: d.name, created_at: d.created_at, last_seen_at: d.last_seen_at };
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function rotatePairCode(): { code: string; expiresAt: number } {
  pairState = {
    code: String(randomInt(100000, 1000000)),
    expiresAt: Date.now() + PAIR_CODE_TTL_MS,
  };
  return pairState;
}

function ensurePairCode(): { code: string; expiresAt: number } {
  if (!pairState.code || Date.now() > pairState.expiresAt) return rotatePairCode();
  return pairState;
}

function findDeviceByToken(store: Store, token: string): RemoteDeviceStored | null {
  if (!token) return null;
  const hash = Buffer.from(hashToken(token), "hex");
  for (const device of loadDevices(store)) {
    const stored = Buffer.from(device.token_hash, "hex");
    if (stored.length === hash.length && timingSafeEqual(stored, hash)) {
      const last = Date.parse(device.last_seen_at);
      if (!Number.isFinite(last) || Date.now() - last > 5000) {
        device.last_seen_at = new Date().toISOString();
        saveDevices(store, loadDevices(store));
      }
      return device;
    }
  }
  return null;
}

export function revokeRemoteDevice(store: Store, deviceId: string): boolean {
  const devices = loadDevices(store);
  const idx = devices.findIndex((d) => d.id === deviceId);
  if (idx < 0) return false;
  devices.splice(idx, 1);
  saveDevices(store, devices);
  for (const [res, id] of runtime.clients) {
    if (id !== deviceId) continue;
    runtime.clients.delete(res);
    try {
      removeSseClient(res);
      res.end();
    } catch {
      /* ignorar */
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// Estado del servidor remoto
// ---------------------------------------------------------------------------

interface RemoteRuntime {
  httpServer: http.Server | null;
  httpsServer: https.Server | null;
  tls: TlsBundle | null;
  host: RemoteHost | null;
  dataDir: string;
  httpError: string | null;
  httpsError: string | null;
  tlsError: string | null;
  clients: Map<ServerResponse, string>;
  discoverySocket: DgramSocket | null;
}

const runtime: RemoteRuntime = {
  httpServer: null,
  httpsServer: null,
  tls: null,
  host: null,
  dataDir: "",
  httpError: null,
  httpsError: null,
  tlsError: null,
  clients: new Map(),
  discoverySocket: null,
};

function listenServer(server: http.Server | https.Server, port: number, host: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      server.removeListener("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

function closeServer(server: http.Server | https.Server | null): Promise<void> {
  if (!server) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    try {
      server.close(finish);
    } catch {
      finish();
      return;
    }
    const timer = setTimeout(() => {
      try {
        (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
      } catch {
        /* ignorar */
      }
      finish();
    }, 300);
    timer.unref?.();
  });
}

function startDiscoveryResponder(): void {
  if (runtime.discoverySocket) return;
  try {
    const socket = createSocket({ type: "udp4", reuseAddr: true });
    runtime.discoverySocket = socket;
    socket.on("error", () => {
      if (runtime.discoverySocket === socket) runtime.discoverySocket = null;
      try {
        socket.close();
      } catch {
        /* ignorar */
      }
    });
    socket.on("message", (msg, rinfo) => {
      try {
        if (msg.toString("utf8").trim() !== DISCOVERY_REQUEST) return;
        const payload = JSON.stringify({
          app: "xarman",
          v: 1,
          name: os.hostname(),
          http_port: remoteHttpPort(),
          https_port: remoteHttpsPort(),
        });
        socket.send(payload, rinfo.port, rinfo.address);
      } catch {
        /* ignorar */
      }
    });
    socket.bind(remoteDiscoveryPort(), "0.0.0.0");
  } catch {
    runtime.discoverySocket = null;
  }
}

function stopDiscoveryResponder(): void {
  const socket = runtime.discoverySocket;
  runtime.discoverySocket = null;
  if (socket) {
    try {
      socket.close();
    } catch {
      /* ignorar */
    }
  }
}

export async function stopRemoteServers(): Promise<void> {
  stopDiscoveryResponder();
  for (const res of runtime.clients.keys()) {
    try {
      removeSseClient(res);
      res.end();
    } catch {
      /* ignorar */
    }
  }
  runtime.clients.clear();
  const httpSrv = runtime.httpServer;
  const httpsSrv = runtime.httpsServer;
  runtime.httpServer = null;
  runtime.httpsServer = null;
  runtime.host = null;
  runtime.tls = null;
  await Promise.all([closeServer(httpSrv), closeServer(httpsSrv)]);
}

export async function syncRemote(store: Store, host: RemoteHost): Promise<void> {
  if (!store.settings.remote_enabled) {
    await stopRemoteServers();
    runtime.dataDir = "";
    runtime.httpError = null;
    runtime.httpsError = null;
    runtime.tlsError = null;
    return;
  }
  if (runtime.httpServer || runtime.httpsServer) {
    if (
      runtime.dataDir === store.dataDir &&
      runtime.host === host &&
      runtime.httpServer?.listening &&
      (!runtime.tls || runtime.httpsServer?.listening)
    ) {
      runtime.host = host;
      startDiscoveryResponder();
      return;
    }
    await stopRemoteServers();
  }
  runtime.host = host;
  runtime.dataDir = store.dataDir;
  runtime.httpError = null;
  runtime.httpsError = null;
  runtime.tlsError = null;
  const ips = lanAddresses();
  try {
    runtime.tls = getOrCreateTls(store, ips);
  } catch (error) {
    runtime.tls = null;
    runtime.tlsError = error instanceof Error ? error.message : String(error);
  }
  const handler = (protocol: "http" | "https") => (req: IncomingMessage, res: ServerResponse) => {
    void handleRemoteRequest(req, res, protocol, store, host).catch((error) => {
      const status = error instanceof RemoteHttpError ? error.status : 500;
      const message = error instanceof Error ? error.message : "Error interno.";
      if (!res.headersSent) sendRemoteJson(res, status, { error: message });
      else {
        try {
          res.end();
        } catch {
          /* ignorar */
        }
      }
    });
  };
  const httpServer = http.createServer(handler("http"));
  try {
    await listenServer(httpServer, remoteHttpPort(), remoteBindHost());
    runtime.httpServer = httpServer;
  } catch (error) {
    runtime.httpError = error instanceof Error ? error.message : String(error);
    try {
      httpServer.close();
    } catch {
      /* ignorar */
    }
  }
  if (runtime.tls) {
    const httpsServer = https.createServer({ key: runtime.tls.key, cert: runtime.tls.cert }, handler("https"));
    try {
      await listenServer(httpsServer, remoteHttpsPort(), remoteBindHost());
      runtime.httpsServer = httpsServer;
    } catch (error) {
      runtime.httpsError = error instanceof Error ? error.message : String(error);
      try {
        httpsServer.close();
      } catch {
        /* ignorar */
      }
    }
  }
  if (runtime.httpServer?.listening || runtime.httpsServer?.listening) {
    startDiscoveryResponder();
  }
}

export async function getRemoteInfo(store: Store): Promise<RemoteInfo> {
  const code = ensurePairCode();
  const ip = primaryLanIp();
  const enabled = Boolean(store.settings.remote_enabled);
  const httpPort = remoteHttpPort();
  const httpsPort = remoteHttpsPort();
  const httpBase = ip ? `http://${ip}:${httpPort}` : null;
  const httpsBase = ip ? `https://${ip}:${httpsPort}` : null;
  const setupUrl = httpBase ? `${httpBase}/m?pair=${code.code}&setup=1&https=${httpsPort}` : null;
  let qrDataUrl: string | null = null;
  if (enabled && setupUrl) {
    try {
      qrDataUrl = await QRCode.toDataURL(setupUrl, {
        errorCorrectionLevel: "M",
        margin: 1,
        width: 440,
        color: { dark: "#04101f", light: "#ffffff" },
      });
    } catch {
      qrDataUrl = null;
    }
  }
  return {
    enabled,
    running: Boolean(runtime.httpServer?.listening || runtime.httpsServer?.listening),
    http_port: httpPort,
    https_port: httpsPort,
    lan_ip: ip,
    http_url: httpBase ? `${httpBase}/m` : null,
    https_url: httpsBase ? `${httpsBase}/m` : null,
    setup_url: setupUrl,
    ca_crt_url: httpBase ? `${httpBase}/remote/ca.crt` : null,
    ca_cer_url: httpBase ? `${httpBase}/remote/ca.cer` : null,
    pair_code: code.code,
    pair_expires_at: code.expiresAt,
    qr_data_url: qrDataUrl,
    devices: loadDevices(store)
      .map(publicDevice)
      .sort((a, b) => a.created_at.localeCompare(b.created_at)),
    errors: {
      http: runtime.httpError,
      https: runtime.httpsError,
      tls: runtime.tlsError,
    },
  };
}

// ---------------------------------------------------------------------------
// Firewall de Windows (regla para la red local; requiere UAC solo al pulsar)
// ---------------------------------------------------------------------------

let firewallCache: { value: boolean; expiresAt: number } | null = null;

export async function firewallRuleExists(force = false): Promise<boolean> {
  if (!force && firewallCache && Date.now() < firewallCache.expiresAt) return firewallCache.value;
  return new Promise((resolve) => {
    try {
      const child = spawn(
        "powershell",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `$ok=$false; ` +
            `if (Get-NetFirewallRule -DisplayName '${FIREWALL_RULE}' -ErrorAction SilentlyContinue) { $ok=$true }; ` +
            `if (-not $ok) { ` +
            `$apps=@(Get-NetFirewallApplicationFilter -ErrorAction SilentlyContinue | Where-Object { $_.Program -and (($_.Program -replace '"','') -match 'node\\.exe$') }); ` +
            `foreach ($app in $apps) { ` +
            `$r=Get-NetFirewallRule -Name $app.InstanceID -ErrorAction SilentlyContinue; ` +
            `if ($r -and $r.Enabled -eq 'True' -and $r.Direction -eq 'Inbound' -and $r.Action -eq 'Allow' -and $r.Profile -match 'Any|Public|Private') { $ok=$true; break } ` +
            `} }; ` +
            `if ($ok) { 'YES' } else { 'NO' }`,
        ],
        { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] },
      );
      let out = "";
      const remember = (value: boolean) => {
        firewallCache = { value, expiresAt: Date.now() + 120_000 };
        resolve(value);
      };
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          /* ignorar */
        }
        remember(false);
      }, 12_000);
      child.stdout?.on("data", (chunk: Buffer) => {
        out += chunk.toString("utf8");
      });
      child.on("close", () => {
        clearTimeout(timer);
        remember(out.includes("YES"));
      });
      child.on("error", () => {
        clearTimeout(timer);
        remember(false);
      });
    } catch {
      resolve(false);
    }
  });
}

export async function allowFirewallRule(): Promise<{ ok: boolean; allowed: boolean; error?: string }> {
  const ports = `${remoteHttpPort()},${remoteHttpsPort()}`;
  const udpPort = remoteDiscoveryPort();
  const script =
    `$ErrorActionPreference='Stop'; ` +
    `$n='${FIREWALL_RULE}'; ` +
    `Get-NetFirewallRule -DisplayName $n -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue; ` +
    `New-NetFirewallRule -DisplayName $n -Direction Inbound -Action Allow -Protocol TCP -LocalPort ${ports} -RemoteAddress LocalSubnet -Profile Any | Out-Null; ` +
    `$n2='XARMAN Remote Discovery (LAN)'; ` +
    `Get-NetFirewallRule -DisplayName $n2 -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue; ` +
    `New-NetFirewallRule -DisplayName $n2 -Direction Inbound -Action Allow -Protocol UDP -LocalPort ${udpPort} -RemoteAddress LocalSubnet -Profile Any | Out-Null`;
  const tmp = path.join(os.tmpdir(), `xarman-fw-${randomBytes(4).toString("hex")}.ps1`);
  fs.writeFileSync(tmp, script, "utf8");
  try {
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (!done) {
          done = true;
          resolve();
        }
      };
      try {
        const ps = spawn(
          "powershell",
          [
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            `try { Start-Process -FilePath 'powershell' -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','${tmp.replace(/'/g, "''")}' } catch { exit 1 }`,
          ],
          { windowsHide: true, stdio: "ignore" },
        );
        const timer = setTimeout(() => {
          try {
            ps.kill();
          } catch {
            /* ignorar */
          }
          finish();
        }, 60_000);
        ps.on("close", () => {
          clearTimeout(timer);
          finish();
        });
        ps.on("error", () => {
          clearTimeout(timer);
          finish();
        });
      } catch {
        finish();
      }
    });
  } finally {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignorar */
    }
  }
  const allowed = await firewallRuleExists(true);
  return allowed
    ? { ok: true, allowed: true }
    : {
        ok: false,
        allowed: false,
        error: "No se pudo crear la regla de Firewall (¿cancelaste el aviso de administrador?).",
      };
}

// ---------------------------------------------------------------------------
// Utilidades HTTP
// ---------------------------------------------------------------------------

const REMOTE_MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".map": "application/json",
  ".txt": "text/plain; charset=utf-8",
};

function sendRemoteJson(res: ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  });
  res.end(body);
}

function readRemoteBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let done = false;
    req.on("data", (chunk: Buffer) => {
      if (done) return;
      total += chunk.length;
      if (total > maxBytes) {
        done = true;
        reject(new RemoteHttpError(413, "El cuerpo de la solicitud es demasiado grande."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!done) {
        done = true;
        resolve(Buffer.concat(chunks));
      }
    });
    req.on("error", (err) => {
      if (!done) {
        done = true;
        reject(err);
      }
    });
  });
}

async function readRemoteJson<T = Record<string, unknown>>(req: IncomingMessage, maxBytes = 1_000_000): Promise<T> {
  const buffer = await readRemoteBody(req, maxBytes);
  if (buffer.length === 0) return {} as T;
  try {
    return JSON.parse(buffer.toString("utf8")) as T;
  } catch {
    throw new RemoteHttpError(400, "JSON inválido.");
  }
}

function remoteTokenFrom(req: IncomingMessage, url: URL): string {
  const header = req.headers["x-xarman-remote"];
  if (typeof header === "string" && header.trim()) return header.trim();
  const auth = req.headers.authorization;
  if (typeof auth === "string" && /^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, "").trim();
  return url.searchParams.get("token") ?? "";
}

function normalizeDeviceName(raw: unknown): string {
  const clean = String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  return clean || "Celular";
}

// ---------------------------------------------------------------------------
// Estáticos de la PWA remota
// ---------------------------------------------------------------------------

const REMOTE_STATIC_FILES = new Set([
  "/remote.html",
  "/favicon.png",
  "/xarman-remote.webmanifest",
  "/remote-icon-192.png",
  "/remote-icon-512.png",
  "/sw.js",
]);

function serveRemoteStatic(req: IncomingMessage, res: ServerResponse, pathname: string): void {
  if (pathname === "/" || pathname === "") {
    res.writeHead(302, { Location: "/m", "Cache-Control": "no-store" });
    res.end();
    return;
  }
  let rel: string;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400);
    res.end("Bad request");
    return;
  }
  if (rel === "/m" || rel === "/m/") rel = "/remote.html";
  const isAsset = rel.startsWith("/assets/") && !rel.includes("..");
  if (!REMOTE_STATIC_FILES.has(rel) && !isAsset) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
    return;
  }
  if (!fs.existsSync(REMOTE_HTML)) {
    res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Falta compilar la interfaz remota. Ejecuta: npm run build");
    return;
  }
  const filePath = path.resolve(DIST_DIR, "." + rel);
  if (!filePath.toLowerCase().startsWith(DIST_DIR.toLowerCase() + path.sep)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  if (rel === "/remote.html") {
    const headers: Record<string, string> = {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy":
        "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob: data:; " +
        "style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; " +
        "manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'",
    };
    res.writeHead(200, headers);
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    res.end(fs.readFileSync(filePath));
    return;
  }
  const cacheControl =
    rel === "/sw.js" || rel === "/xarman-remote.webmanifest" || rel === "/remote.html"
      ? "no-cache"
      : "public, max-age=86400";
  res.writeHead(200, {
    "Content-Type": REMOTE_MIME[ext] ?? "application/octet-stream",
    "Cache-Control": cacheControl,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  fs.createReadStream(filePath).pipe(res);
}

function remoteApkPath(store: Store): string | null {
  const candidates = [
    process.env.XARMAN_REMOTE_APK,
    path.join(store.dataDir, "remote-app", "XARMAN-Remoto.apk"),
    path.resolve(__dirname, "..", "android", "XARMAN-Remoto.apk"),
    path.resolve(__dirname, "..", "android", "xarman-remote.apk"),
  ].filter((candidate): candidate is string => Boolean(candidate));
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).size > 1000) return candidate;
    } catch {
      /* siguiente candidato */
    }
  }
  return null;
}

function serveApk(store: Store, res: ServerResponse, method: string): void {
  const apk = remoteApkPath(store);
  if (!apk) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    res.end("La app Android de XARMAN todavía no está disponible.");
    return;
  }
  try {
    const stat = fs.statSync(apk);
    res.writeHead(200, {
      "Content-Type": "application/vnd.android.package-archive",
      "Content-Disposition": 'attachment; filename="XARMAN-Remoto.apk"',
      "Content-Length": stat.size,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    });
    if (method === "HEAD") {
      res.end();
      return;
    }
    fs.createReadStream(apk).pipe(res);
  } catch {
    res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("No se pudo leer la app Android.");
  }
}

function serveCaCert(store: Store, res: ServerResponse, pathname: string, method: string): void {
  let bundle: { pem: string; der: Buffer };
  try {
    bundle = getCaBundle(store);
  } catch (error) {
    res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
    res.end(`No se pudo generar el certificado: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  const der = pathname === "/remote/ca.cer";
  const body = der ? bundle.der : Buffer.from(bundle.pem, "utf8");
  res.writeHead(200, {
    "Content-Type": "application/x-x509-ca-cert",
    "Content-Disposition": `attachment; filename="${der ? "XARMAN-Local-CA.cer" : "XARMAN-Local-CA.crt"}"`,
    "Content-Length": body.length,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(method === "HEAD" ? undefined : body);
}

// ---------------------------------------------------------------------------
// API remota (solo para celulares emparejados)
// ---------------------------------------------------------------------------

function sendDirectRemoteReply(
  store: Store,
  res: ServerResponse,
  device: RemoteDeviceStored,
  text: string,
  replyText: string,
  opts?: { provider?: string; model?: string; voice?: string },
): void {
  const provider = opts?.provider ?? "guardian";
  const model = opts?.model ?? "guardian";
  broadcast("remote-command", { text, device_name: device.name, device_id: device.id });
  const willSpeakOnPc =
    store.settings.remote_tts_pc !== false && store.settings.voice_enabled !== false;
  broadcast("remote-reply", {
    reply: replyText,
    cancelled: false,
    pc_voice: willSpeakOnPc,
    steps: 0,
    provider,
    model,
    voice: opts?.voice,
    device_name: device.name,
  });
  if (willSpeakOnPc) {
    void speakOnPc(store, replyText, opts?.voice)
      .catch(() => false)
      .finally(() => {
        broadcast("remote-voice-done", { device_name: device.name });
      });
  }
  sendRemoteJson(res, 200, {
    reply: replyText,
    provider,
    model,
    steps: 0,
    voice: opts?.voice,
    pc_voice: willSpeakOnPc,
  });
}

async function handleRemoteRequest(
  req: IncomingMessage,
  res: ServerResponse,
  protocol: "http" | "https",
  store: Store,
  host: RemoteHost,
): Promise<void> {
  const url = new URL(req.url ?? "/", `${protocol}://${req.headers.host ?? "xarman.local"}`);
  const pathname = url.pathname;
  const method = req.method ?? "GET";

  if (!pathname.startsWith("/remote-api/")) {
    if (method !== "GET" && method !== "HEAD") {
      res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Method not allowed");
      return;
    }
    if (pathname === "/remote/ca.crt" || pathname === "/remote/ca.cer") {
      serveCaCert(store, res, pathname, method);
      return;
    }
    if (pathname === "/remote/xarman.apk" || pathname === "/remote/app.apk") {
      serveApk(store, res, method);
      return;
    }
    serveRemoteStatic(req, res, pathname);
    return;
  }

  if (pathname === "/remote-api/pair" && method === "POST") {
    const body = await readRemoteJson<{ code?: string; name?: string }>(req, 10_000);
    const code = ensurePairCode();
    const given = String(body.code ?? "").replace(/\D/g, "");
    if (Date.now() > code.expiresAt || given !== code.code) {
      throw new RemoteHttpError(401, "Código de emparejamiento incorrecto o vencido. Mira el código nuevo en el PC.");
    }
    const devices = loadDevices(store);
    if (devices.length >= MAX_DEVICES) {
      throw new RemoteHttpError(400, "Ya hay 8 celulares emparejados. Borra uno desde Ajustes en el PC.");
    }
    const token = randomBytes(24).toString("hex");
    const now = new Date().toISOString();
    const device: RemoteDeviceStored = {
      id: randomUUID(),
      name: normalizeDeviceName(body.name),
      token_hash: hashToken(token),
      created_at: now,
      last_seen_at: now,
    };
    devices.push(device);
    saveDevices(store, devices);
    sendRemoteJson(res, 200, {
      token,
      device: publicDevice(device),
      app_version: host.appVersion,
      secure: protocol === "https",
    });
    return;
  }

  // Todo lo demás requiere un dispositivo emparejado.
  const device = findDeviceByToken(store, remoteTokenFrom(req, url));
  if (!device) {
    throw new RemoteHttpError(401, "Emparejamiento requerido.");
  }

  if (pathname === "/remote-api/me" && method === "GET") {
    sendRemoteJson(res, 200, {
      device: publicDevice(device),
      app_version: host.appVersion,
      secure: protocol === "https",
      tts_phone: store.settings.remote_tts_phone === true && store.settings.voice_enabled !== false,
      voice_enabled: store.settings.voice_enabled !== false,
      wake_word: store.settings.wake_word || "Xarman",
    });
    return;
  }

  if (pathname === "/remote-api/state" && method === "GET") {
    const live = host.getLiveState();
    const fresh = live.updatedAt > 0 && Date.now() - live.updatedAt < 8000;
    let activity = fresh ? live.activity : "idle";
    if (host.isBusy() && activity === "idle") activity = "thinking";
    const bass = bassBoostStatus(store);
    sendRemoteJson(res, 200, {
      activity,
      busy: host.isBusy(),
      guardian_alarm: guardianAlarmActive(),
      bass_enabled: bass.enabled,
      bass_available: bass.available,
      awaitingCommand: fresh && live.awaitingCommand,
      pendingConfirm: fresh && live.pendingConfirm,
      followupActive: fresh && live.followupActive,
      handsFree: fresh ? live.handsFree : true,
      recording: fresh && live.recording,
      wakeWord: live.wakeWord || "Xarman",
      device: publicDevice(device),
      app_version: host.appVersion,
      tts_phone: store.settings.remote_tts_phone === true && store.settings.voice_enabled !== false,
      updatedAt: Date.now(),
    });
    return;
  }

  if (pathname === "/remote-api/events" && method === "GET") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    });
    res.write(": connected\n\n");
    host.cancelShutdownTimer();
    addSseClient(res);
    runtime.clients.set(res, device.id);
    const ping = setInterval(() => {
      try {
        res.write(": ping\n\n");
      } catch {
        /* cliente cerrado */
      }
    }, 20_000);
    req.on("close", () => {
      clearInterval(ping);
      removeSseClient(res);
      runtime.clients.delete(res);
      host.scheduleIdleShutdown();
    });
    return;
  }

  if (pathname === "/remote-api/command" && method === "POST") {
    const body = await readRemoteJson<{ text?: string }>(req, 20_000);
    const text = String(body.text ?? "").trim();
    if (!text) throw new RemoteHttpError(400, "La orden está vacía.");
    if (text.length > 2000) throw new RemoteHttpError(400, "La orden es demasiado larga (máximo 2.000 caracteres).");
    const directSay = extractDirectSay(text);
    if (directSay) {
      sendDirectRemoteReply(store, res, device, text, directSay, {
        provider: "xarman",
        model: "jorge",
        voice: JORGE_VOICE,
      });
      return;
    }
    if (isGuardianPausePhrase(text)) {
      if (store.settings.guardian_enabled === true || guardianAlarmActive()) {
        const wasActive = guardianAlarmActive();
        if (wasActive) {
          authorizeGuardian(store, Math.round(GUARDIAN_PAUSE_MS / 1000));
          sendDirectRemoteReply(
            store,
            res,
            device,
            text,
            "Autorización recibida, señor. Puede manipular el PC con calma.",
          );
        } else {
          pauseGuardian(Math.round(GUARDIAN_PAUSE_MS / 1000));
          const mins = Math.round(GUARDIAN_PAUSE_MS / 60000);
          sendDirectRemoteReply(
            store,
            res,
            device,
            text,
            `Entendido, señor. Pauso el guardián ${mins} minutos; puede manipular el PC con calma.`,
          );
        }
      } else {
        sendDirectRemoteReply(
          store,
          res,
          device,
          text,
          "El modo guardián está desactivado, señor; puede manipular el PC sin alarma.",
        );
      }
      return;
    }
    if (isGuardianResumePhrase(text)) {
      if (guardianAlarmActive()) {
        sendDirectRemoteReply(
          store,
          res,
          device,
          text,
          "El guardián ya está activo, señor. Si eres tú, di «te autorizo» para quitar la alarma.",
        );
        return;
      }
      if (store.settings.guardian_enabled !== true) {
        store.settings.guardian_enabled = true;
        store.saveSettings();
      }
      syncGuardian(store);
      resumeGuardian();
      sendDirectRemoteReply(
        store,
        res,
        device,
        text,
        "Guardián activado de nuevo, señor. Vigilaré el PC.",
      );
      return;
    }
    if (host.isBusy()) {
      throw new RemoteHttpError(409, "XARMAN ya está procesando una tarea, señor. Espera o pulsa Detener.");
    }
    broadcast("remote-command", {
      text,
      device_name: device.name,
      device_id: device.id,
    });
    try {
      const reply = await host.runExclusive(text);
      const willSpeakOnPc =
        store.settings.remote_tts_pc !== false &&
        store.settings.voice_enabled !== false &&
        !reply.cancelled &&
        Boolean(String(reply.reply ?? "").trim());
      broadcast("remote-reply", {
        reply: reply.reply,
        cancelled: Boolean(reply.cancelled),
        pc_voice: willSpeakOnPc,
        steps: reply.steps,
        provider: reply.provider,
        model: reply.model,
        voice: reply.voice,
        device_name: device.name,
      });
      if (willSpeakOnPc) {
        void speakOnPc(store, reply.reply, reply.voice)
          .catch(() => false)
          .finally(() => {
            broadcast("remote-voice-done", { device_name: device.name });
          });
      }
      sendRemoteJson(res, 200, { ...reply, pc_voice: willSpeakOnPc });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      broadcast("remote-reply", {
        reply: "",
        error: message,
        cancelled: false,
        pc_voice: false,
        device_name: device.name,
      });
      throw new RemoteHttpError(400, message);
    }
    return;
  }

  if (pathname === "/remote-api/cancel" && method === "POST") {
    stopPcSpeech();
    const cancelled = cancelCurrentRun();
    sendRemoteJson(res, 200, { ok: true, cancelled });
    return;
  }

  if (pathname === "/remote-api/transcribe" && method === "POST") {
    const body = await readRemoteJson<{ audioBase64?: string; mime?: string }>(req, 24_000_000);
    try {
      const text = await transcribeAudio(
        store,
        String(body.audioBase64 ?? ""),
        typeof body.mime === "string" && body.mime ? body.mime : "audio/wav",
      );
      sendRemoteJson(res, 200, { text });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new RemoteHttpError(400, message);
    }
    return;
  }

  if (pathname === "/remote-api/tts" && method === "POST") {
    const body = await readRemoteJson<{ text?: string }>(req, 20_000);
    if (store.settings.remote_tts_phone !== true || store.settings.voice_enabled === false) {
      throw new RemoteHttpError(403, "La voz en el celular está desactivada en el PC.");
    }
    const text = String(body.text ?? "").trim().slice(0, 2000);
    if (!text) throw new RemoteHttpError(400, "No hay texto para hablar.");
    try {
      const speech = await synthesizeSpeech(store, text);
      sendRemoteJson(res, 200, speech);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new RemoteHttpError(400, message);
    }
    return;
  }

  if (pathname === "/remote-api/bass" && method === "POST") {
    const body = await readRemoteJson<{ enabled?: boolean; toggle?: boolean }>(req, 10_000);
    try {
      const status =
        typeof body.enabled === "boolean" ? setBassBoost(store, body.enabled) : toggleBassBoost(store);
      sendRemoteJson(res, 200, {
        ...status,
        message: status.enabled ? "Modo bajo activado." : "Modo bajo desactivado.",
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new RemoteHttpError(400, message);
    }
    return;
  }

  if (pathname === "/remote-api/media" && method === "POST") {
    const body = await readRemoteJson<{ action?: string }>(req, 10_000);
    try {
      const result = await mediaAction(String(body.action ?? ""));
      sendRemoteJson(res, 200, result);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new RemoteHttpError(400, message);
    }
    return;
  }

  throw new RemoteHttpError(404, "Ruta remota no encontrada.");
}
