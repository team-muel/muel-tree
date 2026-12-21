import { jsPDF } from "jspdf";

type Entry = { content: string; date: string };
type Section = { title: string; color: string; entries: Entry[] };

// The built-in PDF fonts lack Hangul. Paint locally using the same system
// fonts as the preview, with a single reusable canvas even on narrow screens.
export async function saveNotePdf(owner: string, sections: Section[]) {
  await document.fonts.ready;
  const pdf = new jsPDF({ unit: "pt", format: "a4" });
  const { pageSize } = pdf.internal;
  const width = pageSize.getWidth(), height = pageSize.getHeight();
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(width * 2);
  canvas.height = Math.ceil(height * 2);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("그리기 기능을 사용할 수 없어요.");
  ctx.scale(2, 2);
  ctx.textBaseline = "top";
  const date = new Date().toISOString().slice(0, 10);
  const margin = 40, lineHeight = 18, inner = width - 2 * margin;
  const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter("ko") : null;
  let y = 0, page = 0;

  function start() {
    if (page++) pdf.addPage();
    ctx!.fillStyle = "#ffffff";
    ctx!.fillRect(0, 0, width, height);
    ctx!.fillStyle = "#312958";
    ctx!.font = "bold 17px sans-serif";
    ctx!.fillText("내 메모와 받은 롤링페이퍼", margin, 35);
    ctx!.font = "10px sans-serif";
    ctx!.fillText(owner, margin, 62, inner - 120);
    ctx!.fillText(`${date}   /   ${page}`, width - margin - 100, 62);
    ctx!.fillStyle = "#8174d8";
    ctx!.fillRect(margin, 82, inner, 1);
    y = 100;
  }
  function flush() {
    pdf.addImage(canvas.toDataURL("image/jpeg", 0.95), "JPEG", 0, 0, width, height);
  }
  function label(section: Section, entry: Entry, continued: boolean) {
    ctx!.font = "bold 10px sans-serif";
    ctx!.fillStyle = section.color;
    ctx!.fillText([section.title, entry.date, continued && "계속"].filter(Boolean).join("   ·   "), margin, y);
    y += 18;
    ctx!.font = "11px sans-serif";
    ctx!.fillStyle = "#1c1c24";
  }

  start();
  for (const section of sections) {
    for (const entry of section.entries) {
      if (y + 18 + 2 * lineHeight > height - margin) { flush(); start(); }
      label(section, entry, false);
      const write = (line: string) => {
        if (y + lineHeight > height - margin) {
          flush();
          start();
          label(section, entry, true);
        }
        ctx.fillText(line, margin, y, inner);
        y += lineHeight;
      };
      for (const paragraph of entry.content.split(/\r\n?|\n/)) {
        let line = "", length = 0;
        for (const item of segmenter?.segment(paragraph) ?? paragraph) {
          const glyph = typeof item === "string" ? item : item.segment;
          const size = ctx.measureText(glyph).width;
          if (line && length + size > inner) {
            write(line);
            line = "";
            length = 0;
          }
          line += glyph;
          length += size;
        }
        write(line);
      }
      y += 12;
    }
  }
  flush();
  pdf.save(`muel-weave-${date}.pdf`);
}
