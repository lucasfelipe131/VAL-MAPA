// VAL Geomap — escape de texto para HTML, SVG e XML (usado pelos arquivos de saída e pelo croqui).
export const esc = s => String(s ?? '').replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]))
