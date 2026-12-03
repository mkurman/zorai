import { useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { getBridge } from "@/lib/bridge";
import { ImageLightbox } from "@/zorai/features/threads/ImageLightbox";
import { Presence } from "@/components/Presence";
import { MessageExportTimeContext, timestampedFileName } from "./tablePng";
import { standaloneSvg, svgViewBoxSize, svgWithIntrinsicSize } from "./mermaidSvg";

type MermaidModule = typeof import("mermaid")["default"];

function ToolIcon({ label, paths, onClick, disabled = false, active = false }: { label: string; paths: string[]; onClick: () => void; disabled?: boolean; active?: boolean }) {
  return (
    <button type="button" className={["zorai-mermaid__icon", active ? "is-active" : ""].filter(Boolean).join(" ")} title={label} aria-label={label} disabled={disabled} onClick={onClick}>
      <svg viewBox="0 0 24 24" aria-hidden="true">{paths.map((d) => <path key={d} d={d} />)}</svg>
    </button>
  );
}

function ExportMenu({ disabled, options }: { disabled: boolean; options: Array<{ label: string; onSelect: () => void }> }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);
  return (
    <div ref={ref} className="zorai-mermaid__export">
      <button type="button" className={["zorai-mermaid__icon", "zorai-mermaid__icon--menu", open ? "is-active" : ""].filter(Boolean).join(" ")} title="Export diagram" aria-label="Export diagram" aria-haspopup="menu" aria-expanded={open} disabled={disabled} onClick={() => setOpen((value) => !value)}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11" /><path d="M7 10l5 5 5-5" /><path d="M5 20h14" /></svg>
        <svg viewBox="0 0 24 24" className="zorai-mermaid__caret" aria-hidden="true"><path d="M7 10l5 5 5-5" /></svg>
      </button>
      {open ? (
        <div className="zorai-mermaid__menu" role="menu">
          {options.map((option) => (
            <button key={option.label} type="button" role="menuitem" onClick={() => { setOpen(false); option.onSelect(); }}>
              Export as {option.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

let mermaidPromise: Promise<MermaidModule> | null = null;

function loadMermaid(): Promise<MermaidModule> {
  mermaidPromise ??= import("mermaid").then(({ default: mermaid }) => mermaid);
  return mermaidPromise.then((mermaid) => {
    mermaid.initialize({
      startOnLoad: false,
      theme: document.documentElement.dataset.appearance === "light" ? "neutral" : "dark",
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--font-ui").trim() || undefined,
      securityLevel: "strict",
      suppressErrorRendering: true,
    });
    return mermaid;
  });
}

export function useMermaidSvg(source: string): { svg: string | null; error: string | null } {
  const renderId = `zorai-mermaid-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const [state, setState] = useState<{ svg: string | null; error: string | null }>({ svg: null, error: null });

  useEffect(() => {
    let cancelled = false;
    const handle = window.setTimeout(() => {
      void loadMermaid()
        .then((mermaid) => mermaid.render(renderId, source.trim()))
        .then(({ svg }) => {
          if (!cancelled) setState({ svg, error: null });
        })
        .catch((reason: unknown) => {
          if (!cancelled) {
            setState((current) => ({
              svg: current.svg,
              error: reason instanceof Error ? reason.message : String(reason),
            }));
          }
        });
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [renderId, source]);

  return state;
}

function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportPng(svg: string, fileName: string) {
  const image = new Image();
  image.onload = () => {
    const scale = 2;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, image.naturalWidth * scale);
    canvas.height = Math.max(1, image.naturalHeight * scale);
    const context = canvas.getContext("2d");
    if (!context) return;
    context.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--bg-primary").trim() || "#111318";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => {
      if (blob) downloadBlob(blob, fileName);
    }, "image/png");
  };
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(standaloneSvg(svg))}`;
}

export function MermaidDiagram({ source, fileName: namedFile }: { source: string; fileName?: string }) {
  const exportTime = useContext(MessageExportTimeContext);
  const fileName = namedFile ?? timestampedFileName("diagram", exportTime);
  const { svg, error } = useMermaidSvg(source);
  const [zoom, setZoom] = useState(1);
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const naturalSize = useMemo(() => (svg ? svgViewBoxSize(svg) : null), [svg]);

  const fitToViewport = () => {
    const viewport = viewportRef.current;
    const diagram = canvasRef.current?.querySelector("svg");
    if (!viewport || !diagram) return;
    const rect = diagram.getBoundingClientRect();
    const style = getComputedStyle(viewport);
    const paddingX = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
    const paddingY = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    const maxHeight = parseFloat(style.maxHeight);
    const width = naturalSize?.width ?? rect.width / zoom;
    const height = naturalSize?.height ?? rect.height / zoom;
    if (!(width > 0) || !(height > 0)) return;
    const widthRatio = (viewport.clientWidth - paddingX) / width;
    const heightRatio = Number.isFinite(maxHeight) ? (maxHeight - paddingY) / height : widthRatio;
    setZoom(Math.min(4, Math.max(0.25, Math.min(widthRatio, heightRatio))));
  };

  return (
    <div className="zorai-mermaid">
      <div className="zorai-mermaid__toolbar">
        <ToolIcon label="Zoom out" onClick={() => setZoom((value) => Math.max(0.25, value - 0.25))} paths={["M5 12h14"]} />
        <span className="zorai-mermaid__zoom">{Math.round(zoom * 100)}%</span>
        <ToolIcon label="Zoom in" onClick={() => setZoom((value) => Math.min(4, value + 0.25))} paths={["M12 5v14", "M5 12h14"]} />
        <ToolIcon label="Reset zoom to 100%" onClick={() => setZoom(1)} paths={["M4 12a8 8 0 1 0 2.3-5.7", "M4 4v4h4"]} />
        <ToolIcon label="Fit to view" disabled={!svg} onClick={fitToViewport} paths={["M9 4H4v5", "M15 4h5v5", "M9 20H4v-5", "M15 20h5v-5"]} />
        <ToolIcon label="Open full screen with zoom and pan" disabled={!svg} onClick={() => setExpanded(true)} paths={["M4 9V4h5", "M20 9V4h-5", "M4 15v5h5", "M20 15v5h-5", "M4 4l6 6", "M20 4l-6 6", "M4 20l6-6", "M20 20l-6-6"]} />
        <span className="zorai-mermaid__spacer" />
        <ToolIcon
          label={copied ? "Source copied" : "Copy source"}
          active={copied}
          onClick={() => {
            const bridge = getBridge();
            if (bridge?.writeClipboardText) void bridge.writeClipboardText(source);
            else void navigator.clipboard?.writeText(source);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          }}
          paths={copied ? ["M5 12.5l4.5 4.5L19 7.5"] : ["M9 9h10v11H9z", "M15 9V5H5v11h4"]}
        />
        <ExportMenu
          disabled={!svg}
          options={[
            { label: "SVG", onSelect: () => svg && downloadBlob(new Blob([standaloneSvg(svg)], { type: "image/svg+xml" }), `${fileName}.svg`) },
            { label: "PNG", onSelect: () => svg && exportPng(svg, `${fileName}.png`) },
          ]}
        />
      </div>
      {error ? <div className="zorai-mermaid__error">Diagram error: {error}</div> : null}
      <div
        ref={viewportRef}
        className="zorai-mermaid__viewport"
        onWheel={(event) => {
          if (!event.ctrlKey) return;
          event.preventDefault();
          setZoom((value) => Math.min(4, Math.max(0.25, value - Math.sign(event.deltaY) * 0.1)));
        }}
      >
        {svg ? (
          <div
            ref={canvasRef}
            className={["zorai-mermaid__canvas", naturalSize ? "zorai-mermaid__canvas--sized" : ""].filter(Boolean).join(" ")}
            style={naturalSize
              ? { width: naturalSize.width * zoom, height: naturalSize.height * zoom }
              : { transform: `scale(${zoom})` }}
            onDoubleClick={() => setExpanded(true)}
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        ) : !error ? (
          <div className="zorai-mermaid__loading">Rendering diagram…</div>
        ) : null}
      </div>
      <Presence value={expanded && svg}>
        {(shownSvg, closing) => (
          <ImageLightbox
            src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgWithIntrinsicSize(shownSvg))}`}
            name={fileName}
            vector
            closing={closing}
            onClose={() => setExpanded(false)}
          />
        )}
      </Presence>
    </div>
  );
}

export function MermaidEditor({
  initialSource,
  path,
  onSaved,
}: {
  initialSource: string;
  path: string;
  onSaved?: (source: string) => void;
}) {
  const [source, setSource] = useState(initialSource);
  const [status, setStatus] = useState<string | null>(null);
  const dirty = source !== initialSource;
  const save = async () => {
    const writeFsText = getBridge()?.writeFsText;
    if (!writeFsText) {
      setStatus("Saving is not available in this environment.");
      return;
    }
    const ok = await writeFsText(path, source);
    setStatus(ok ? "Saved." : "Save failed.");
    if (ok) onSaved?.(source);
  };

  return (
    <div className="zorai-mermaid-editor">
      <div className="zorai-mermaid-editor__source">
        <div className="zorai-mermaid__toolbar">
          <span>Source{dirty ? " (unsaved)" : ""}</span>
          <span className="zorai-mermaid__spacer" />
          {status ? <span>{status}</span> : null}
          <button type="button" className="zorai-data-table__action" disabled={!dirty} onClick={() => void save()}>Save</button>
        </div>
        <textarea
          className="zorai-mermaid-editor__textarea"
          value={source}
          spellCheck={false}
          onChange={(event) => {
            setSource(event.target.value);
            setStatus(null);
          }}
          onKeyDown={(event) => {
            if ((event.ctrlKey || event.metaKey) && event.key === "s") {
              event.preventDefault();
              void save();
            }
          }}
        />
      </div>
      <MermaidDiagram source={source} fileName={path.split("/").pop()?.replace(/\.[^.]+$/, "") || "diagram"} />
    </div>
  );
}
