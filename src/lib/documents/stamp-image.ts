// Préparation (navigateur) de l'image du cachet avant enregistrement : réduction, fond blanc rendu transparent,
// recadrage sur l'encre. Résultat : PNG en data URL.
const MAX_SIDE = 700;

export async function prepareStampImage(file: File): Promise<string> {
  const bmp = await createImageBitmap(file).catch(() => { throw new Error('Image illisible (PNG ou JPEG attendu)'); });
  const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bmp.width * scale));
  canvas.height = Math.max(1, Math.round(bmp.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Traitement de l\'image impossible');
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const px = img.data;
  // Encre franche par ligne / colonne : les ombres et poussières du scan ne doivent pas élargir le cadrage.
  const inCol = new Array<number>(canvas.width).fill(0), inRow = new Array<number>(canvas.height).fill(0);
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      const i = (y * canvas.width + x) * 4;
      // Plus le pixel est clair, plus il devient transparent (≥ 235 : papier ; ≤ 190 : encre) — bords sans liseré blanc.
      const light = Math.min(px[i], px[i + 1], px[i + 2]);
      if (light > 190) px[i + 3] = Math.round(px[i + 3] * Math.max(0, (235 - light) / 45));
      if (px[i + 3] > 120) { inCol[x]++; inRow[y]++; }
    }
  }
  const inked = (n: number) => n >= 3;
  const left = inCol.findIndex(inked), right = inCol.findLastIndex(inked);
  const top = inRow.findIndex(inked), bottom = inRow.findLastIndex(inked);
  if (right < 0 || bottom < 0) throw new Error('Aucun cachet visible sur cette image');
  ctx.putImageData(img, 0, 0);
  const out = document.createElement('canvas');
  out.width = right - left + 1;
  out.height = bottom - top + 1;
  out.getContext('2d')?.drawImage(canvas, left, top, out.width, out.height, 0, 0, out.width, out.height);
  return out.toDataURL('image/png');
}
