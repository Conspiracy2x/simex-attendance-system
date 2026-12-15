import { Download, FileSpreadsheet, LoaderCircle } from "lucide-react";
import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";

type FileState = "reading" | "open" | "reviewed" | "error";
type ImportStep = "Setup" | "Upload" | "Review and validate" | "Confirm import" | "Import results";
const stepNumber: Record<ImportStep, number> = {
  Setup: 1,
  Upload: 2,
  "Review and validate": 3,
  "Confirm import": 4,
  "Import results": 5,
};

export function ImportStage({ step }: { step: ImportStep }) {
  return (
    <p className="text-xs font-medium text-muted-foreground" aria-live="polite">
      Step {stepNumber[step]} of 5 · {step}
    </p>
  );
}

export function ImportCounts({
  items,
}: {
  items: [string, number, { onClick: () => void; active: boolean }?][];
}) {
  return (
    <dl className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
      {items.map(([label, count, action]) => (
        <div key={label} className="relative rounded-md border bg-card px-3 py-2">
          <dt className="text-xs text-muted-foreground">
            {action ? (
              <button
                type="button"
                className="text-left underline decoration-dotted underline-offset-2 after:absolute after:inset-0 hover:text-foreground"
                aria-pressed={action.active}
                aria-label={`${label}: ${count.toLocaleString()}`}
                onClick={action.onClick}
              >
                {label}
              </button>
            ) : (
              label
            )}
          </dt>
          <dd className="text-sm font-semibold tabular-nums">{count.toLocaleString()}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ImportTemplate({
  name,
  description,
  href,
  onDownload,
  disabled,
}: {
  name: string;
  description: string;
  disabled?: boolean;
} & ({ href: string; onDownload?: never } | { href?: never; onDownload: () => void })) {
  return (
    <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 gap-y-1.5 rounded-md border bg-card px-3 py-2 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:gap-3">
      <FileSpreadsheet aria-hidden="true" className="size-5 text-muted-foreground" />
      <div className="min-w-0">
        <p className="text-sm font-medium">{name}</p>
        <p className="text-xs break-words text-muted-foreground">{description}</p>
      </div>
      {href && !disabled ? (
        <Button
          asChild
          type="button"
          size="sm"
          variant="outline"
          className="col-start-2 min-h-11 justify-self-start sm:col-start-auto"
        >
          <a href={href} download aria-label={`Download ${name}`}>
            <Download aria-hidden="true" /> Download
          </a>
        </Button>
      ) : (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="col-start-2 min-h-11 justify-self-start sm:col-start-auto"
          disabled={disabled}
          onClick={onDownload}
          aria-label={`Download ${name}`}
        >
          <Download aria-hidden="true" /> Download
        </Button>
      )}
    </div>
  );
}

function displaySize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

export function ImportFile({
  title,
  description,
  extensions = [".xlsx"],
  file,
  state,
  records,
  maxBytes,
  error,
  disabled,
  onSelect,
  onRemove,
}: {
  title: string;
  description: string;
  extensions?: readonly string[];
  file: File | null;
  state?: FileState | undefined;
  records?: number | undefined;
  maxBytes?: number;
  error?: string;
  disabled?: boolean;
  onSelect: (file: File) => void;
  onRemove: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const browse = useRef<HTMLButtonElement>(null);
  const [selectionError, setSelectionError] = useState("");
  const status =
    state === "reading"
      ? "Reading file…"
      : state === "reviewed"
        ? "File checked. Review individual rows below."
        : state === "error"
          ? "Could not prepare this file."
          : state === "open"
            ? "Workbook opened. Check the column matches."
            : "";
  const problem = selectionError || error;
  return (
    <section className="min-w-0 rounded-md border bg-muted/30 p-3" aria-label={title}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        <span className="rounded-md border bg-card p-2 text-muted-foreground">
          {state === "reading" ? (
            <LoaderCircle className="size-5 motion-safe:animate-spin" aria-hidden="true" />
          ) : (
            <FileSpreadsheet aria-hidden="true" className="size-5" />
          )}
        </span>
        <div className="min-w-0 flex-1 basis-40">
          <p className="text-sm font-medium [overflow-wrap:anywhere]" title={file?.name}>
            {file?.name ?? title}
          </p>
          {!file && <p className="text-xs text-muted-foreground">{description}</p>}
          <p className="text-xs text-muted-foreground">
            {file
              ? displaySize(file.size)
              : extensions.join(" · ") + (maxBytes ? ` · Up to ${displaySize(maxBytes)}` : "")}
            {records !== undefined && ` · ${records.toLocaleString()} records`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <Button
            ref={browse}
            type="button"
            size="sm"
            variant={file ? "outline" : "default"}
            className="min-h-11"
            disabled={disabled}
            onClick={() => input.current?.click()}
          >
            {file ? "Change file" : "Browse files"}
          </Button>
          {file && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="min-h-11"
              disabled={disabled}
              onClick={() => {
                setSelectionError("");
                onRemove();
                browse.current?.focus();
              }}
            >
              Remove file
            </Button>
          )}
        </div>
        <input
          ref={input}
          type="file"
          hidden
          aria-label={title}
          accept={extensions.join(",")}
          disabled={disabled}
          onChange={(event) => {
            const next = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (!next) return;
            if (!extensions.some((extension) => next.name.toLowerCase().endsWith(extension))) {
              setSelectionError(`Choose a supported file (${extensions.join(" or ")}).`);
              return;
            }
            if (maxBytes && next.size > maxBytes) {
              setSelectionError(`Choose a file no larger than ${displaySize(maxBytes)}.`);
              return;
            }
            if (!next.size) {
              setSelectionError("This file is empty. Choose another file.");
              return;
            }
            setSelectionError("");
            onSelect(next);
          }}
        />
      </div>
      {status && (
        <p role="status" className="mt-2 text-xs text-muted-foreground">
          {status}
        </p>
      )}
      {problem && (
        <p role="alert" className="mt-2 text-sm break-words text-destructive">
          {problem}
        </p>
      )}
    </section>
  );
}
