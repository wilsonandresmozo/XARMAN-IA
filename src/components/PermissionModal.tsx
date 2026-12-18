import { AlertTriangle, Check, ShieldAlert, ShieldCheck, X } from "lucide-react";
import type { PermissionDecision, PermissionRequest } from "../lib/types";

interface Props {
  request: PermissionRequest;
  onRespond: (decision: PermissionDecision) => void;
}

const TOOL_LABELS: Record<string, string> = {
  write_text_file: "Escribir archivo",
  run_powershell: "Ejecutar comando de PowerShell",
  delegate_to_opencode: "Delegar tarea a OpenCode",
};

export default function PermissionModal({ request, onRespond }: Props) {
  const danger = request.risk === "danger";
  const argsText = JSON.stringify(request.args, null, 2);
  const hasArgs = argsText !== "{}";

  return (
    <div className="modal-backdrop">
      <div
        className={`modal permission-modal ${danger ? "danger" : "confirm"}`}
        role="alertdialog"
        aria-modal="true"
      >
        <div className="permission-glow" />
        <div className="permission-icon">
          {danger ? <ShieldAlert size={30} /> : <AlertTriangle size={30} />}
        </div>
        <span className={`risk-badge ${request.risk}`}>
          {danger ? "RIESGO ALTO · SIEMPRE SE CONFIRMA" : "REQUIERE TU CONFIRMACIÓN"}
        </span>
        <h2>{danger ? "Acción sensible en tu equipo" : "Xarman quiere hacer un cambio"}</h2>
        <p className="permission-desc">
          {danger
            ? "Esta herramienta puede ejecutar comandos en tu PC. Revisa con cuidado antes de autorizar; esta acción no se recordará para la sesión."
            : "Esta herramienta puede modificar archivos o lanzar un agente externo. Puedes permitirla una vez o durante esta sesión."}
        </p>

        <div className="permission-tool">
          <span className="permission-tool-label">
            {TOOL_LABELS[request.tool] ?? "Herramienta"}
          </span>
          <code>{request.tool}</code>
        </div>

        {hasArgs && <pre className="permission-args">{argsText}</pre>}

        <div className="permission-actions">
          <button type="button" className="btn ghost" onClick={() => onRespond("deny")}>
            <X size={16} /> Denegar
          </button>
          {!danger && (
            <button
              type="button"
              className="btn secondary"
              onClick={() => onRespond("allow_always")}
            >
              <ShieldCheck size={16} /> Permitir siempre (sesión)
            </button>
          )}
          <button
            type="button"
            className={`btn ${danger ? "danger" : "primary"}`}
            onClick={() => onRespond("allow_once")}
          >
            <Check size={16} /> Permitir una vez
          </button>
        </div>
        <p className="permission-foot">
          Si no respondes en 3 minutos, la acción se cancelará automáticamente.
        </p>
      </div>
    </div>
  );
}
