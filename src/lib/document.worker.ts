import type { ParsedDocument } from "./document-parser";

export async function parseDocument(
  kind: "word" | "spreadsheet",
  buffer: ArrayBuffer,
): Promise<ParsedDocument> {
  if (kind === "word") {
    const mammoth = (await import("mammoth/mammoth.browser.js")).default;
    const result = await mammoth.convertToHtml(
      { arrayBuffer: buffer },
      {
        externalFileAccess: false,
        includeEmbeddedStyleMap: false,
        convertImage: mammoth.images.imgElement(async (image) => ({
          src: /^image\/(png|jpeg|gif|webp|bmp)$/.test(image.contentType)
            ? `data:${image.contentType};base64,${await image.readAsBase64String()}`
            : "",
        })),
      },
    );
    return { kind: "word", html: result.value };
  }
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const sheets = workbook.worksheets.slice(0, 20).map((sheet) => {
    // ExcelJS scans every row for columnCount. Read it once per sheet.
    const { name, rowCount: totalRows, columnCount: totalColumns } = sheet;
    const rows = Array.from({ length: Math.min(totalRows, 200) }, (_, i) => {
      const row = sheet.getRow(i + 1);
      return Array.from({ length: Math.min(totalColumns, 50) }, (_, j) => {
        const cell = row.getCell(j + 1);
        if (cell.value instanceof Date)
          return cell.value.toISOString().slice(0, 10);
        if (cell.formula && cell.result === undefined)
          return `=${cell.formula}`;
        return cell.text;
      });
    });
    return { name, totalRows, totalColumns, rows };
  });
  return { kind: "spreadsheet", sheets, totalSheets: workbook.worksheets.length };
}

if (typeof document === "undefined") {
  self.onmessage = async ({ data }: MessageEvent<{ kind: ParsedDocument["kind"]; buffer: ArrayBuffer }>) => {
    try {
      self.postMessage({ result: await parseDocument(data.kind, data.buffer) });
    } catch {
      self.postMessage({ error: true });
    }
  };
}
