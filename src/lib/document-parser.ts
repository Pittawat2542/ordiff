import workerUrl from "./document.worker.ts?worker&url";

export interface PreviewSheet {
  name: string;
  rows: string[][];
  totalRows: number;
  totalColumns: number;
}
export type ParsedDocument =
  | { kind: "word"; html: string }
  | { kind: "spreadsheet"; sheets: PreviewSheet[]; totalSheets: number };

export async function parseDocumentOffThread(
  kind: "word" | "spreadsheet",
  buffer: ArrayBuffer,
  signal: AbortSignal,
): Promise<ParsedDocument> {
  const unreadable = "This document could not be read. It may be damaged or password protected.";
  if (typeof Worker === "undefined") {
    try {
      const { parseDocument } = await import(/* @vite-ignore */ workerUrl);
      return await parseDocument(kind, buffer);
    } catch {
      throw new Error(unreadable);
    }
  }
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerUrl, { type: "module" });
    const stop = () => {
      clearTimeout(timer);
      worker.terminate();
      signal.removeEventListener("abort", abort);
    };
    const abort = () => {
      stop();
      reject(new DOMException("Preview cancelled", "AbortError"));
    };
    const timer = setTimeout(() => {
      stop();
      reject(
        new Error(
          "This document took too long to open. Download it to continue.",
        ),
      );
    }, 20000);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) return abort();
    worker.onmessage = (event) => {
      stop();
      if (event.data.error) reject(new Error(unreadable));
      else resolve(event.data.result);
    };
    worker.onerror = () => {
      stop();
      reject(new Error("This document could not be read."));
    };
    const copy = buffer.slice(0);
    worker.postMessage({ kind, buffer: copy }, [copy]);
  });
}
