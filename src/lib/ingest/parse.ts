/** Local document parsing (no network): TXT, Markdown, text-based PDF, DOCX. */
import { sanitizeText } from "../core/sections";

export async function parseUpload(name: string, bytes: Uint8Array): Promise<{ text: string; format: string }> {
  const ext = (name.split(".").pop() ?? "").toLowerCase();
  if (ext === "pdf") {
    const { extractText, getDocumentProxy } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    const { text } = await extractText(pdf, { mergePages: true });
    const out = sanitizeText(Array.isArray(text) ? text.join("\n\n") : text).trim();
    if (!out) throw new Error("No extractable text in this PDF (scanned PDFs are not supported).");
    return { text: out + "\n", format: "pdf" };
  }
  if (ext === "docx") {
    const mammoth = await import("mammoth");
    const r = await mammoth.extractRawText({ buffer: Buffer.from(bytes) });
    return { text: sanitizeText(r.value).trim() + "\n", format: "docx" };
  }
  if (["txt", "md", "markdown", "text", ""].includes(ext)) {
    const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    return { text: sanitizeText(text), format: ext === "txt" || ext === "text" ? "text" : "markdown" };
  }
  throw new Error(`Unsupported file type .${ext} — use .txt, .md, .pdf or .docx`);
}
