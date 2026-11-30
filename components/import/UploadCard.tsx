"use client";

// Choose a file and send it. When the workbook has several sheets the server
// lists them and stores nothing; the owner picks one and the same file is
// sent again with that sheet's name.

import { useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FileSpreadsheet, Loader2, Upload } from "lucide-react";
import Sheet from "@/components/ui/Sheet";
import { Card, btnPrimary } from "@/components/ui/DetailParts";
import { cn } from "@/lib/utils";
import { importApi } from "@/lib/import/ui/api";
import { LOCAL_MESSAGES, messageFor } from "@/lib/import/ui/messages";
import { UPLOAD_ACCEPT, fileProblem } from "@/lib/import/ui/upload";
import { ErrorNote, OptionButton } from "./parts";

export default function UploadCard() {
  const router = useRouter();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const inFlight = useRef(false);
  const [file, setFile] = useState<File | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sheets, setSheets] = useState<string[] | null>(null);

  function choose(next: File | null) {
    setError(null);
    setSheets(null);
    if (!next) {
      setFile(null);
      return;
    }
    const problem = fileProblem(next);
    if (problem) {
      setFile(null);
      setError(LOCAL_MESSAGES[problem] ?? null);
      if (inputRef.current) inputRef.current.value = "";
      return;
    }
    setFile(next);
  }

  async function send(sheetName?: string) {
    if (!file || inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setError(null);
    const result = await importApi.upload(file, sheetName);
    inFlight.current = false;
    if (!result.ok) {
      setSending(false);
      setError(messageFor(result));
      return;
    }
    if ("needsSheet" in result.data) {
      setSending(false);
      setSheets(result.data.sheets);
      return;
    }
    // Keep the button busy while the next page opens.
    router.push(`/import/${result.data.importId}`);
  }

  return (
    <Card title="New import">
      <div className="flex flex-col gap-4 px-5 pb-5 lg:px-6 lg:pb-6">
        <p className="text-[13px] text-muted-foreground">
          An .xlsx or .csv file, up to 4 MB and 2,000 rows. The file itself is not kept: only what is read from it, until
          you import or discard it.
        </p>

        <input
          ref={inputRef}
          id={inputId}
          type="file"
          accept={UPLOAD_ACCEPT}
          className="sr-only"
          onChange={(event) => choose(event.target.files?.[0] ?? null)}
          disabled={sending}
        />
        <label
          htmlFor={inputId}
          className={cn(
            "flex min-h-[88px] cursor-pointer items-center gap-3 rounded-[16px] border border-dashed border-border bg-card-alt px-4 py-3 transition-colors hover:bg-accent",
            "focus-within:ring-[3px] focus-within:ring-ring/50",
            sending && "pointer-events-none opacity-60",
          )}
        >
          <FileSpreadsheet size={28} className="shrink-0 text-primary" aria-hidden />
          <span className="min-w-0">
            <span className="block truncate text-[14px] font-bold text-foreground">{file ? file.name : "Choose a file"}</span>
            <span className="block text-[12px] text-muted-foreground-subtle">
              {file ? `${(file.size / 1024).toLocaleString("en-IN", { maximumFractionDigits: 0 })} KB · tap to choose another` : ".xlsx or .csv"}
            </span>
          </span>
        </label>

        {error && <ErrorNote>{error}</ErrorNote>}

        <button type="button" className={cn(btnPrimary, "w-full sm:w-auto sm:self-end")} disabled={!file || sending} onClick={() => send()}>
          {sending ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <Upload size={15} aria-hidden />}
          {sending ? "Reading the file…" : "Upload and read"}
        </button>
      </div>

      <Sheet
        open={sheets !== null}
        onOpenChange={(open) => {
          if (!open && !sending) setSheets(null);
        }}
        title="Which sheet?"
        description="This file has more than one sheet. Choose the one with your customers or pledges."
        dismissible={!sending}
      >
        <div className="flex flex-col gap-2">
          {(sheets ?? []).map((name) => (
            <OptionButton key={name} onClick={() => send(name)} disabled={sending}>
              {name}
            </OptionButton>
          ))}
          {sending && (
            <p role="status" className="flex items-center gap-2 text-[13px] text-muted-foreground">
              <Loader2 size={15} className="animate-spin" aria-hidden /> Reading the sheet…
            </p>
          )}
          {error && <ErrorNote>{error}</ErrorNote>}
        </div>
      </Sheet>
    </Card>
  );
}
