"use client";

// The import page: upload a new file, and the shop's earlier imports.

import { useState } from "react";
import { FileUp } from "lucide-react";
import ImportList from "./ImportList";
import UploadCard from "./UploadCard";
import { HeaderBand, PageShell } from "./parts";

export default function ImportHome() {
  // Bumped when an undo from the list changes the list.
  const [listVersion, setListVersion] = useState(0);
  return (
    <PageShell>
      <HeaderBand
        title="Import from Excel"
        subtitle="Bring your customers and pledges in from an .xlsx or .csv file. You check everything before anything is saved."
        backHref="/dashboard"
        backLabel="Back to dashboard"
        icon={<FileUp size={22} className="shrink-0 text-primary" aria-hidden />}
      />
      <UploadCard />
      <ImportList version={listVersion} onChanged={() => setListVersion((n) => n + 1)} />
    </PageShell>
  );
}
