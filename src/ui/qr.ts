// QR codes drawn as SVG with soft round dots and solid finder squares.
import qrcode from 'qrcode-generator';

export function qrSvg(data: string, col = '#150a2c'): string {
  const q = qrcode(0, 'M');
  q.addData(data, 'Byte');
  q.make();
  const n = q.getModuleCount(), m = 1, size = n + m * 2;
  const finder = (r: number, c: number) => (r < 7 && c < 7) || (r < 7 && c >= n - 7) || (r >= n - 7 && c < 7);
  let dots = '';
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++) if (q.isDark(r, c) && !finder(r, c)) dots += `<circle cx="${c + m + 0.5}" cy="${r + m + 0.5}" r="0.46"/>`;
  const eye = (x: number, y: number) =>
    `<rect x="${x + 0.5}" y="${y + 0.5}" width="6" height="6" rx="1.8" fill="none" stroke="${col}" stroke-width="1"/><rect x="${x + 2}" y="${y + 2}" width="3" height="3" rx="0.9"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="geometricPrecision"><g fill="${col}">${dots}${eye(m, m)}${eye(m + n - 7, m)}${eye(m, m + n - 7)}</g></svg>`;
}

/** The text a phone camera reads as "join this Wi-Fi". */
export function wifiCode(ssid: string, pass: string): string {
  const esc = (s: string) => s.replace(/([\;,:"])/g, '\\$1');
  return `WIFI:T:WPA;S:${esc(ssid)};P:${esc(pass)};;`;
}
