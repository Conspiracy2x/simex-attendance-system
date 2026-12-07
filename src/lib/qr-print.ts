// Worker QR codes: the code holds only the worker's permanent random identifier, never
// their name or number, so a printed card reveals nothing by being scanned elsewhere.
export interface QrCard {
  name: string;
  code: string;
  token: string;
}
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** A large, sharp QR image suitable for printing on an ID card. */
export async function qrPng(token: string, size = 1024): Promise<string> {
  const qr = await import("qrcode");
  return qr.toDataURL(token, { margin: 2, width: size, errorCorrectionLevel: "M" });
}

/** Opens the print dialog with one card per worker: QR code, name and employee ID. */
export async function printQrCards(cards: readonly QrCard[], heading: string): Promise<void> {
  const qr = await import("qrcode");
  const items = await Promise.all(
    cards.map(async (c) => {
      const svg = await qr.toString(c.token, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
      return `<div class="card">${svg}<p class="name">${escapeHtml(c.name)}</p><p class="code">${escapeHtml(c.code)}</p></div>`;
    }),
  );
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(heading)}</title><style>
@page{size:A4;margin:10mm}
*{box-sizing:border-box}
body{margin:0;font-family:Arial,Helvetica,sans-serif;color:#101B3D}
.grid{display:grid;grid-template-columns:repeat(${cards.length === 1 ? 1 : 3},1fr);gap:5mm}
.card{border:1px solid #c9ced8;border-radius:3mm;padding:4mm;text-align:center;break-inside:avoid;page-break-inside:avoid}
.card svg{width:${cards.length === 1 ? "90mm" : "44mm"};height:auto;display:block;margin:0 auto}
.name{margin:2mm 0 0;font-size:${cards.length === 1 ? "18pt" : "11pt"};font-weight:700;overflow-wrap:anywhere}
.code{margin:1mm 0 0;font-size:${cards.length === 1 ? "14pt" : "10pt"}}
</style></head><body><div class="grid">${items.join("")}</div></body></html>`;
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
  frame.onload = () => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
    setTimeout(() => frame.remove(), 60000);
  };
  frame.srcdoc = html;
  document.body.appendChild(frame);
}
